// The Flap flow against Flap's real Pool Launch Portal, on local forks of BSC testnet. Nothing is signed or
// sent to a public network, and no key is needed.
//
// It takes two forks, because no single chain ID serves both sides:
//   1. chain 31337: create the Launcher through the Portal, bid sealed, settle, unwrap. FHE is Hardhat's local
//      mock, which needs this ID (Zama's live network cannot decrypt for a fork). The factory is marked as
//      enabled in the forked state (see `enableFactory`). Flap's `launch` reverts here: UnsupportedChain.
//   2. chain 97: the production factory creates a Launcher through the Portal, the result settled in pass 1 is
//      written over its sale (see `SettledSaleStub`), and the Launcher launches on Flap and PancakeSwap.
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
const e = parseEther;

/** One fork of BSC testnet with the Sotto contracts a Launcher factory needs. */
async function fork(chainId?: number) {
  const connection = await network.create({ network: 'hardhatMainnet', override: { chainId, forking: { url: RPC } } });
  const { viem } = connection;
  const publicClient = await viem.getPublicClient();
  assert.ok((await publicClient.getCode({ address: PORTAL }))?.length, 'no Pool Launch Portal on this fork');
  console.log('forked BSC testnet at block', await publicClient.getBlockNumber(), 'as chain', await publicClient.getChainId());
  const wrappers = await viem.deployContract('ConfidentialWrapperFactory');
  await wrappers.write.getOrCreate([WBNB]);
  const cwbnb = await viem.getContractAt('ConfidentialWrapper', await wrappers.read.wrapperOf([WBNB]));
  const sottoFactory = await viem.deployContract('SottoFactory', [cwbnb.address, wrappers.address]);
  const portal = await viem.getContractAt('contracts/flap/vendor/IPortal.sol:IPortal', PORTAL);
  const wbnb = await viem.getContractAt('MockWBNB', WBNB); // same deposit/withdraw/ERC-20 surface as WBNB
  return { connection, viem, publicClient, wrappers, cwbnb, sottoFactory, portal, wbnb };
}

// ---------------------------------------------------------------------------------------------
// Pass 1: the sealed round
// ---------------------------------------------------------------------------------------------

const sealedFork = await fork();
const { viem, fhevm, networkHelpers } = sealedFork.connection;
const { publicClient, cwbnb, sottoFactory, portal, wbnb } = sealedFork;
const [creator, ada, ben, cleo] = await viem.getWalletClients();
type Wallet = typeof creator;

// The production factory reads Flap's addresses by chain ID; this fork is 31337, so they are passed in.
const factory = await viem.deployContract('SottoLauncherFactoryHarness', [sottoFactory.address, WBNB, PORTAL, GUARDIAN]);
await enableFactory(factory.address);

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

/** The creation form, ABI-encoded as `Portal.newLauncher` carries it. */
function form(floorRaise: bigint, ceilingRaise: bigint, closesAt: bigint): Hex {
  return encodeAbiParameters(
    [{ type: 'tuple', components: [
      { type: 'string' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' },
      { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }, { type: 'uint256' },
    ] }],
    [['Murmur', 'MURMUR', 'bafy-test', TOKENS_FOR_SALE, floorRaise, ceilingRaise, 4, 0n, closesAt]],
  );
}

async function open(floorRaise: bigint, ceilingRaise: bigint) {
  const closesAt = BigInt((await publicClient.getBlock()).timestamp) + 3600n;
  const data = form(floorRaise, ceilingRaise, closesAt);
  const { result } = await portal.simulate.newLauncher([factory.address, data], { account: creator!.account.address });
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

/** Settles a sale and returns the public numbers its Launcher reads. */
async function settled(l: Launch) {
  await settleAndUnwrap(l);
  const certificate = await l.sale.read.certificate();
  return { certificate, bidCount: await l.sale.read.bidCount(), quote: await l.launcher.read.proceeds() };
}

const main = await open(e('10'), e('40'));
console.log('pass 1: Launcher created through the Portal:', main.launcher.address);
await bid(main, ada, 3, e('15'));
await bid(main, ben, 1, e('10'));
await bid(main, cleo, 0, e('20'));
const result = await settled(main);
const { certificate, quote } = result;
console.log('certified raise', formatEther(certificate.raised * RATE), 'BNB; proceeds', formatEther(quote), 'BNB');
assert.equal(await wbnb.read.balanceOf([main.launcher.address]), quote);
await assert.rejects(main.launcher.simulate.launch([mineSalt()]), (error) => {
  // Flap's own contracts only know chains 56 and 97.
  assert.equal(findRevertData(error), concatHex(['0xc3a55c98', numberToHex(31337, { size: 32 })]));
  return true;
});
console.log('launch on this fork reverts in Flap\'s contracts: UnsupportedChain(31337)');

// A 0.001 BNB round, to find the Portal's creation floor in pass 2.
const tiny = await open(e('0.001'), e('0.004'));
await bid(tiny, ada, 3, e('0.001'));
const tinyResult = await settled(tiny);

// ---------------------------------------------------------------------------------------------
// Pass 2: the launch
// ---------------------------------------------------------------------------------------------

const live = await fork(97);
const [creator2, winner] = await live.viem.getWalletClients();
const factory2 = await live.viem.deployContract('SottoLauncherFactory', [live.sottoFactory.address, WBNB]);

/** A Launcher on the second fork, holding the sale result and the WBNB that pass 1 produced. */
async function carryOver(floorRaise: bigint, ceilingRaise: bigint, from: Awaited<ReturnType<typeof settled>>) {
  const closesAt = BigInt((await live.publicClient.getBlock()).timestamp) + 3600n;
  const data = form(floorRaise, ceilingRaise, closesAt);
  const { result: address } = await live.portal.simulate.newLauncher([factory2.address, data], { account: creator2!.account.address });
  await live.portal.write.newLauncher([factory2.address, data], { account: creator2!.account });
  const launcher = await live.viem.getContractAt('SottoLauncher', address);
  const sale = await launcher.read.sale();
  const voucher = await live.viem.getContractAt('LaunchToken', await launcher.read.voucher());
  const config = await (await live.viem.getContractAt('SottoSale', sale)).read.config();
  const stub = await live.viem.deployContract('SettledSaleStub', [
    live.cwbnb.address, config.saleToken, from.certificate, from.bidCount,
  ]);
  await live.connection.networkHelpers.setCode(sale, (await live.publicClient.getCode({ address: stub.address }))!);
  assert.equal(await launcher.read.proceeds(), from.quote);
  await live.wbnb.write.deposit({ account: creator2!.account, value: from.quote });
  await live.wbnb.write.transfer([launcher.address, from.quote], { account: creator2!.account });
  return { launcher, sale, voucher };
}

const second = await carryOver(e('10'), e('40'), result);
console.log('pass 2: Launcher created through the Portal by the production factory:', second.launcher.address);
const hash = await second.launcher.write.launch([mineSalt()]);
const receipt = await live.publicClient.getTransactionReceipt({ hash });
const token = await second.launcher.read.token();
const pool = await second.launcher.read.pool();
const pair = parseAbi([
  'function getReserves() view returns (uint112, uint112, uint32)',
  'function token0() view returns (address)',
]);
const [r0, r1] = await live.publicClient.readContract({ address: pool, abi: pair, functionName: 'getReserves' });
const token0 = (await live.publicClient.readContract({ address: pool, abi: pair, functionName: 'token0' })) as Address;
const [tokenReserve, quoteReserve] = token0.toLowerCase() === token.toLowerCase() ? [r0, r1] : [r1, r0];
const perToken = (quoteReserve * 10n ** 18n) / tokenReserve;
const certified = (certificate.price * RATE) / (TOKENS_FOR_SALE / 1000n);
console.log('token', token, 'pool', pool, 'launch gas', receipt.gasUsed);
console.log('pool reserves', formatEther(quoteReserve), 'BNB /', formatEther(tokenReserve), 'tokens');
console.log('opening price (wei per token)', perToken, 'certified', certified);
assert.equal(quoteReserve, quote);
assert.ok(perToken >= certified && perToken - certified <= 1n);

const erc20 = await live.viem.getContractAt('LaunchToken', token);
const sold = certificate.soldUnits * RATE;
assert.equal(await erc20.read.balanceOf([second.launcher.address]), sold);

// Redeem 1:1 and untaxed. Claiming and unwrapping are confidential steps this fork cannot run, so the
// sale's address is impersonated to hand a winner the plain vouchers.
await live.connection.networkHelpers.impersonateAccount(second.sale);
await live.connection.networkHelpers.setBalance(second.sale, e('1'));
await second.voucher.write.transfer([winner!.account.address, sold], { account: second.sale });
await second.voucher.write.approve([second.launcher.address, sold], { account: winner!.account });
await second.launcher.write.redeem([sold], { account: winner!.account });
assert.equal(await erc20.read.balanceOf([winner!.account.address]), sold);
console.log('vouchers redeemed 1:1:', formatEther(sold), 'tokens');

// How small a raise does the Portal accept?
const small = await carryOver(e('0.001'), e('0.004'), tinyResult);
try {
  await small.launcher.simulate.launch([mineSalt()]);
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
