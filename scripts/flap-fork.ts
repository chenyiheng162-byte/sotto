// The whole flow against Flap's real Pool Launch Portal, on a local fork of BSC testnet:
// create a Launcher through the Portal, bid sealed, settle, unwrap, launch, check the PancakeSwap pool.
// Nothing is signed or sent to a public network, and no key is needed. FHE is Hardhat's local mock
// (Zama's live network cannot decrypt for a fork); Flap, PancakeSwap and their state are the real ones,
// with one change: the factory is marked as enabled (see `enableFactory`).
//
//   npm run fork:flap
import assert from 'node:assert/strict';

import { network } from 'hardhat';
import {
  concatHex, decodeErrorResult, encodeAbiParameters, encodeFunctionData, formatEther, getContractAddress, numberToHex, parseAbi,
  parseEther, parseEventLogs, type Address, type Hex,
} from 'viem';

const RPC = process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet.publicnode.com';
// Flap's Pool Launch Portal and tax token implementation (same on BNB Chain and its testnet).
const PORTAL = '0x000042108465206185A077Edc3F3fd2b49060000';
const TOKEN_IMPL = '0x7777c57ff7dc441c1715b2e36fa581c48B782222';
const GUARDIAN = '0x00004d58290854c5E9880F4b5B1993c6Ad8b0000';
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
const RATE = 10n ** 12n;
const TOKENS_FOR_SALE = 1_000_000_000n;

const connection = await network.create({ network: 'hardhatMainnet', override: { forking: { url: RPC } } });
const { viem, fhevm, networkHelpers } = connection;
const publicClient = await viem.getPublicClient();
const [creator, ada, ben, cleo] = await viem.getWalletClients();
type Wallet = typeof creator;

assert.ok((await publicClient.getCode({ address: PORTAL }))?.length, 'no Pool Launch Portal on this fork');
console.log('forked BSC testnet at block', await publicClient.getBlockNumber());

const wrappers = await viem.deployContract('ConfidentialWrapperFactory');
await wrappers.write.getOrCreate([WBNB]);
const cwbnb = await viem.getContractAt('ConfidentialWrapper', await wrappers.read.wrapperOf([WBNB]));
const sottoFactory = await viem.deployContract('SottoFactory', [cwbnb.address, wrappers.address]);
// The production factory reads Flap's addresses by chain ID; a fork has ID 31337, so they are passed in.
const factory = await viem.deployContract('SottoLauncherFactoryHarness', [sottoFactory.address, WBNB, PORTAL, GUARDIAN]);
const portal = await viem.getContractAt('contracts/flap/vendor/IPortal.sol:IPortal', PORTAL);
await enableFactory(factory.address);
const wbnb = await viem.getContractAt('MockWBNB', WBNB); // same deposit/withdraw/ERC-20 surface as WBNB

/**
 * The Portal only takes factories that Flap has enabled, except on chain ID 97 itself. A fork runs as 31337
 * (Zama's mock needs it), so the factory's enabled flag is written into the forked state: the same record
 * Flap's
 * `setLauncherFactoryMultiplier(factory, 10_000, true)` would set. The slot is found by asking the RPC
 * which storage the getter reads.
 */
async function enableFactory(address: Address) {
  const read = () => portal.read.launcherFactoryMultiplier([address]);
  assert.equal((await read())[0], false);
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_createAccessList', params: [{
      to: PORTAL,
      data: encodeFunctionData({ abi: portal.abi, functionName: 'launcherFactoryMultiplier', args: [address] }),
    }, 'latest'] }),
  });
  const { result } = (await response.json()) as { result: { accessList: { address: Address; storageKeys: Hex[] }[] } };
  const slots = result.accessList.find((a) => a.address.toLowerCase() === PORTAL.toLowerCase())?.storageKeys ?? [];
  for (const slot of slots) {
    const before = BigInt((await publicClient.getStorageAt({ address: PORTAL, slot })) ?? '0x0');
    if (before !== 0n) continue; // the proxy slots are set; the factory's record is still empty
    // Packed word: a uint16 multiplier discount (0 = full floor), then the enabled bool.
    await networkHelpers.setStorageAt(PORTAL, slot, 1n << 16n);
    const [enabled, multiplierBps] = await read();
    if (enabled && multiplierBps === 10_000) {
      console.log('factory enabled on the fork (stands in for Flap\'s approval)');
      return;
    }
    await networkHelpers.setStorageAt(PORTAL, slot, before);
  }
  throw new Error('could not find the enabled flag');
}

async function open(floorRaise: bigint, ceilingRaise: bigint) {
  const closesAt = BigInt((await publicClient.getBlock()).timestamp) + 3600n;
  const data = encodeAbiParameters(
    [{ type: 'tuple', components: [
      { type: 'string' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' },
      { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }, { type: 'uint256' },
    ] }],
    [['Murmur', 'MURMUR', 'bafy-test', TOKENS_FOR_SALE, floorRaise, ceilingRaise, 4, 0n, closesAt]],
  );
  const { result } = await portal.simulate.newLauncher([factory.address, data], { account: creator!.account });
  await portal.write.newLauncher([factory.address, data], { account: creator!.account });
  const launcher = await viem.getContractAt('SottoLauncher', result);
  const sale = await viem.getContractAt('SottoSale', await launcher.read.sale());
  assert.equal((await portal.read.getLauncher([launcher.address])).launcherFactory.toLowerCase(), factory.address.toLowerCase());
  return { launcher, sale };
}
type Launch = Awaited<ReturnType<typeof open>>;

async function bid({ sale }: Launch, w: Wallet, rung: number, budget: bigint) {
  await wbnb.write.deposit({ account: w!.account, value: budget });
  await wbnb.write.approve([cwbnb.address, budget], { account: w!.account });
  await cwbnb.write.wrap([w!.account.address, budget], { account: w!.account });
  await cwbnb.write.setOperator([sale.address, 2 ** 40], { account: w!.account });
  const input = await fhevm.client.encryptValues({
    values: [{ type: 'euint8', value: rung }, { type: 'euint64', value: budget / RATE }],
    contractAddress: sale.address,
    userAddress: w!.account.address,
  });
  const [r, b] = input.encryptedValues as unknown as [Hex, Hex];
  await sale.write.bid([r, b, input.inputProof as Hex], { account: w!.account });
}

async function settleAndUnwrap({ launcher, sale }: Launch) {
  await networkHelpers.time.increaseTo((await sale.read.config()).closesAt);
  await sale.write.close();
  const handles = await sale.read.certificateHandles();
  const out = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: handles as never });
  const [rung, at, above] = (out.clearValues as unknown as { value: number | bigint }[]).map((v) => BigInt(v.value));
  await sale.write.finalize([Number(rung), at!, above!, out.checkSignaturesArgs.decryptionProof as Hex]);

  const hash = await launcher.write.unwrapProceeds();
  const { logs } = await publicClient.getTransactionReceipt({ hash });
  const [event] = parseEventLogs({ abi: launcher.abi, logs, eventName: 'ProceedsUnwrapping' });
  const id = event!.args.unwrapRequestId;
  const clear = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: id });
  await cwbnb.write.finalizeUnwrap([id, clear.clearValue, clear.checkSignaturesArgs.decryptionProof as Hex]);
}

/** A salt whose token address ends in 7777, which the Portal requires. */
function mineSalt(): Hex {
  const initCode = concatHex(['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', TOKEN_IMPL, '0x5af43d82803e903d91602b57fd5bf3']);
  for (let i = BigInt(Date.now()) << 32n; ; i++) {
    const salt = numberToHex(i, { size: 32 });
    if (getContractAddress({ opcode: 'CREATE2', from: PORTAL, salt, bytecode: initCode }).endsWith('7777')) return salt;
  }
}

const e = parseEther;
const main = await open(e('10'), e('40'));
console.log('Launcher created through the Portal:', main.launcher.address);
await bid(main, ada, 3, e('15'));
await bid(main, ben, 1, e('10'));
await bid(main, cleo, 0, e('20'));
await settleAndUnwrap(main);
const certificate = await main.sale.read.certificate();
const quote = await main.launcher.read.proceeds();
console.log('certified raise', formatEther(certificate.raised * RATE), 'BNB; proceeds', formatEther(quote), 'BNB');

const hash = await main.launcher.write.launch([mineSalt()]);
const receipt = await publicClient.getTransactionReceipt({ hash });
const token = await main.launcher.read.token();
const pool = await main.launcher.read.pool();
const pair = parseAbi([
  'function getReserves() view returns (uint112, uint112, uint32)',
  'function token0() view returns (address)',
]);
const [r0, r1] = await publicClient.readContract({ address: pool, abi: pair, functionName: 'getReserves' });
const token0 = (await publicClient.readContract({ address: pool, abi: pair, functionName: 'token0' })) as Address;
const [tokenReserve, quoteReserve] = token0.toLowerCase() === token.toLowerCase() ? [r0, r1] : [r1, r0];
const perToken = (quoteReserve * 10n ** 18n) / tokenReserve;
const certified = (certificate.price * RATE) / (TOKENS_FOR_SALE / 1000n);
console.log('token', token, 'pool', pool, 'launch gas', receipt.gasUsed);
console.log('pool reserves', formatEther(quoteReserve), 'BNB /', formatEther(tokenReserve), 'tokens');
console.log('opening price (wei per token)', perToken, 'certified', certified);
assert.equal(quoteReserve, quote);
assert.ok(perToken >= certified && perToken - certified <= 1n);

const erc20 = await viem.getContractAt('LaunchToken', token);
assert.equal(await erc20.read.balanceOf([main.launcher.address]), certificate.soldUnits * RATE);

// A winner redeems a voucher for the Flap token, 1:1 and untaxed.
await main.sale.write.claim([0n]);
const config = await main.sale.read.config();
const cvoucher = await viem.getContractAt('ConfidentialWrapper', config.saleToken);
const voucher = await viem.getContractAt('LaunchToken', await main.launcher.read.voucher());
const balance = (await cvoucher.read.confidentialBalanceOf([ada!.account.address])) as Hex;
const unwrapHash = await cvoucher.write.unwrap([ada!.account.address, ada!.account.address, balance], { account: ada!.account });
const unwrapLogs = (await publicClient.getTransactionReceipt({ hash: unwrapHash })).logs;
const [request] = parseEventLogs({ abi: cvoucher.abi, logs: unwrapLogs, eventName: 'UnwrapRequested' });
const clear = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: request!.args.amount as Hex });
await cvoucher.write.finalizeUnwrap([request!.args.unwrapRequestId!, clear.clearValue, clear.checkSignaturesArgs.decryptionProof as Hex]);
const amount = await voucher.read.balanceOf([ada!.account.address]);
await voucher.write.approve([main.launcher.address, amount], { account: ada!.account });
await main.launcher.write.redeem([amount], { account: ada!.account });
assert.equal(await erc20.read.balanceOf([ada!.account.address]), amount);
console.log('voucher redeemed 1:1:', formatEther(amount), 'tokens');

// How small a raise does the Portal accept? A 0.001 BNB launch shows the creation floor.
const tiny = await open(e('0.001'), e('0.004'));
await bid(tiny, ada, 3, e('0.001'));
await settleAndUnwrap(tiny);
try {
  await tiny.launcher.simulate.launch([mineSalt()]);
  console.log('a 0.001 BNB raise launches');
} catch (error) {
  const data = findRevertData(error);
  let reason = String((error as Error).message).split('\n').slice(0, 4).join(' | ');
  if (data) {
    try {
      const d = decodeErrorResult({ abi: parseAbi(['error LaunchLiquidityTooLow(uint256, uint256)']), data });
      reason = `LaunchLiquidityTooLow: raise worth ${formatEther(d.args[0])} USD, floor ${formatEther(d.args[1])} USD`;
    } catch {
      reason = `revert data ${data.slice(0, 138)}`;
    }
  }
  console.log('a 0.001 BNB raise does not launch:', reason);
}
console.log('OK');

function findRevertData(error: unknown): Hex | undefined {
  for (let e = error as { data?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    const d = typeof e.data === 'object' && e.data ? (e.data as { data?: unknown }).data : e.data;
    if (typeof d === 'string' && d.startsWith('0x') && d.length >= 10) return d as Hex;
  }
  return undefined;
}
