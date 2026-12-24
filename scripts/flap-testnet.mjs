// One Flap launch round on BSC testnet: Flap's real Pool Launch Portal and Zama's live encryption on the same chain.
// Signs with the throwaway keys in .secrets/ and needs about 0.015 tBNB on the deployer. Safe to re-run: it
// picks up from docs/evidence/flap-testnet.json. It also adds the addresses to web/src/deployments.json, which
// is what turns the Flap page of the web app on for BSC testnet. `npm run flap:simulate` checks the first steps for free.
//   npm run flap:testnet [-- --minutes 8]
// `CHAIN=local` rehearses the same steps against the stand-ins set up by `npm run flap:local`.
//
// The last step, `launch`, needs a raise above Flap's creation floor. A test raise is far below it, so on testnet
// the script only simulates that call and records the Portal's answer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  concatHex, encodeAbiParameters, getContractAddress, numberToHex, parseAbi, parseEther, parseEventLogs,
} from 'viem';
import {
  accounts, artifact, chain, deploy, deployments, isLocal, link, makeFhe, publicClient, RPC, send, saveDeployment, testClient, walletFor,
} from './lib.mjs';

const PORTAL_TESTNET = '0x000042108465206185A077Edc3F3fd2b49060000';
const TOKEN_IMPL = '0x7777c57ff7dc441c1715b2e36fa581c48B782222';
const WBNB_TESTNET = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
const RATE = 10n ** 12n; // wei per confidential WBNB base unit
const GAS_MONEY = parseEther('0.001');
const SHIELD = parseEther('0.0025'); // the same for every bidder, so wrapping says nothing about the bid
// [bidder, rung, budget]: demand covers the supply at the second of four prices.
const PLAN = [['ada', 3, parseEther('0.0015')], ['ben', 1, parseEther('0.001')], ['cleo', 0, parseEther('0.002')]];

const i = process.argv.indexOf('--minutes');
const minutes = i < 0 ? 8 : Number(process.argv[i + 1]);
const { deployer, ...bidders } = accounts();

const local = isLocal
  ? Object.fromEntries(readFileSync(new URL('../web/.env.local', import.meta.url), 'utf8').trim().split('\n').map((l) => l.split('=')))
  : undefined;
// BSC_TESTNET_RPC can point at a local fork with chain ID 97. Its transactions exist nowhere else, so nothing is recorded.
const onFork = /127\.0\.0\.1|localhost/.test(RPC);
const file = new URL('../docs/evidence/flap-testnet.json', import.meta.url);
const state = !isLocal && !onFork && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { chain: chain.id, steps: [] };
const save = () => {
  if (isLocal || onFork) return;
  mkdirSync(new URL('./', file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
};
const note = (label, receipt) => {
  state.steps.push({ label, tx: link(receipt.transactionHash), gas: Number(receipt.gasUsed) });
  console.log(label.padEnd(28), `gas ${String(receipt.gasUsed).padStart(8)}`, link(receipt.transactionHash));
  save();
  return receipt;
};

const abi = {
  sale: artifact('SottoSale').abi,
  launcher: artifact('flap/SottoLauncher', 'SottoLauncher').abi,
  wrappers: artifact('ConfidentialWrapper', 'ConfidentialWrapperFactory').abi,
  cwbnb: artifact('ConfidentialWrapper').abi,
  portal: parseAbi(['function newLauncher(address factory, bytes data) returns (address launcher)']),
  wbnb: parseAbi([
    'function deposit() payable', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)',
  ]),
};
const read = (address, a, functionName, args = []) => publicClient.readContract({ address, abi: a, functionName, args });
const call = (who, address, a, functionName, args = []) => send(who, { address, abi: a, functionName, args });

const wbnb = local?.VITE_FLAP_WBNB ?? WBNB_TESTNET;
const portal = local?.VITE_FLAP_PORTAL ?? PORTAL_TESTNET;

// 1. Contracts. On testnet the wrapper factory of the existing deployment is reused.
if (local) {
  Object.assign(state, { factory: local.VITE_FLAP_FACTORY, cwbnb: local.VITE_FLAP_CWBNB });
} else if (!state.factory) {
  const { wrappers } = deployments()[chain.id];
  if (BigInt(await read(wrappers, abi.wrappers, 'wrapperOf', [wbnb])) === 0n) {
    note('confidential WBNB wrapper', await call(deployer, wrappers, abi.wrappers, 'getOrCreate', [wbnb]));
  }
  state.cwbnb = await read(wrappers, abi.wrappers, 'wrapperOf', [wbnb]);
  if (!state.sottoFactory) {
    const r = note('SottoFactory (WBNB)', await deploy(deployer, artifact('SottoFactory'), [state.cwbnb, wrappers]));
    state.sottoFactory = r.contractAddress;
    save();
  }
  const r = note('SottoLauncherFactory', await deploy(deployer,
    artifact('flap/SottoLauncherFactory', 'SottoLauncherFactory'), [state.sottoFactory, wbnb]));
  state.factory = r.contractAddress;
  save();
}

// 2. The Launcher, created through the Portal.
if (!state.launcher) {
  const closesAt = (await publicClient.getBlock()).timestamp + BigInt(minutes * 60);
  const data = encodeAbiParameters(
    [{ type: 'tuple', components: [
      { type: 'string' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' },
      { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }, { type: 'uint256' },
    ] }],
    [['Murmur', 'MURMUR', 'sotto-flap-testnet', 1_000_000_000n, parseEther('0.001'), parseEther('0.004'), 4, 0n, closesAt]],
  );
  const args = [state.factory, data];
  const { result } = await publicClient.simulateContract({
    address: portal, abi: abi.portal, functionName: 'newLauncher', args, account: deployer,
  });
  note('Portal.newLauncher', await call(deployer, portal, abi.portal, 'newLauncher', args));
  state.launcher = result;
  save();
}
const { launcher } = state;
state.sale = await read(launcher, abi.launcher, 'sale');
console.log('launcher', launcher, 'sale', state.sale);
if (!isLocal && !onFork) saveDeployment({ flap: { wbnb, cwbnb: state.cwbnb, portal, factory: state.factory, launcher } });
const config = await read(state.sale, abi.sale, 'config');
const phase = async () => Number(await read(state.sale, abi.sale, 'phase'));
const BIDDING = 0;
const SETTLED = 2;

// 3. Three sealed bids.
for (let n = Number(await read(state.sale, abi.sale, 'bidCount')); n < PLAN.length && (await phase()) === BIDDING; n++) {
  const [name, rung, budget] = PLAN[n];
  const who = bidders[name];
  if (!isLocal) {
    const want = SHIELD + GAS_MONEY;
    const have = await publicClient.getBalance({ address: who.address });
    if (have < want) {
      const hash = await walletFor(deployer).sendTransaction({ to: who.address, value: want - have });
      await publicClient.waitForTransactionReceipt({ hash });
    }
  }
  const deposit = await walletFor(who).writeContract({ address: wbnb, abi: abi.wbnb, functionName: 'deposit', value: SHIELD });
  await publicClient.waitForTransactionReceipt({ hash: deposit });
  await call(who, wbnb, abi.wbnb, 'approve', [state.cwbnb, SHIELD]);
  await call(who, state.cwbnb, abi.cwbnb, 'wrap', [who.address, SHIELD]);
  await call(who, state.cwbnb, abi.cwbnb, 'setOperator', [state.sale, Number(config.closesAt)]);
  const fhe = await makeFhe(who);
  const enc = await fhe.encryptBid(state.sale, who.address, rung, budget / RATE);
  note(`${name}: sealed bid`, await call(who, state.sale, abi.sale, 'bid', [enc.rung, enc.budget, enc.proof]));
  fhe.dispose();
}

// 4. Close, certify, move the raise to the Launcher.
const fhe = await makeFhe(deployer);
if ((await phase()) !== SETTLED) {
  if (isLocal) {
    await testClient.setNextBlockTimestamp({ timestamp: BigInt(config.closesAt) + 1n });
    await testClient.mine({ blocks: 1 });
  } else {
    console.log('waiting for the sale to close…');
    while ((await publicClient.getBlock()).timestamp < config.closesAt) await new Promise((r) => setTimeout(r, 5000));
  }
  if ((await phase()) === BIDDING) note('close', await call(deployer, state.sale, abi.sale, 'close'));
  const handles = await read(state.sale, abi.sale, 'certificateHandles');
  const cert = await retry(() => fhe.decryptPublic([...handles]));
  const [rung, at, above] = cert.values;
  note('finalize', await call(deployer, state.sale, abi.sale, 'finalize', [Number(rung), at, above, cert.proof]));
}
if ((await phase()) !== SETTLED) throw new Error('the sale did not settle');
if (!isLocal) {
  const c = await read(state.sale, abi.sale, 'certificate');
  state.certificate = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, String(v)]));
}

const quote = await read(launcher, abi.launcher, 'proceeds');
state.proceedsWei = String(quote);
if (Number(await read(launcher, abi.launcher, 'stage')) === 0 && (await read(wbnb, abi.wbnb, 'balanceOf', [launcher])) < quote) {
  if (!state.unwrapRequestId) {
    const r = note('unwrapProceeds', await call(deployer, launcher, abi.launcher, 'unwrapProceeds'));
    state.unwrapRequestId = parseEventLogs({ abi: abi.launcher, logs: r.logs, eventName: 'ProceedsUnwrapping' })[0].args.unwrapRequestId;
    save();
  }
  const out = await retry(() => fhe.decryptPublic([state.unwrapRequestId]));
  note('finalizeUnwrap', await call(deployer, state.cwbnb, abi.cwbnb, 'finalizeUnwrap', [state.unwrapRequestId, out.values[0], out.proof]));
}
console.log('raise held by the Launcher:', String(await read(wbnb, abi.wbnb, 'balanceOf', [launcher])), 'wei WBNB');

// 5. Every bidder claims: vouchers and a refund, still encrypted.
for (const [n, [name]] of PLAN.entries()) {
  if (n >= Number(await read(state.sale, abi.sale, 'bidCount'))) break;
  if ((await read(state.sale, abi.sale, 'getBid', [BigInt(n)])).claimed) continue;
  note(`${name}: claim`, await call(bidders[name], state.sale, abi.sale, 'claim', [BigInt(n)]));
}

// 6. Launch. Simulated first, so a raise under Flap's floor costs nothing.
if (Number(await read(launcher, abi.launcher, 'stage')) === 0) {
  const args = [mineSalt()];
  try {
    await publicClient.simulateContract({ address: launcher, abi: abi.launcher, functionName: 'launch', args, account: deployer });
    note('launch', await call(deployer, launcher, abi.launcher, 'launch', args));
    state.launch = 'done';
  } catch (e) {
    state.launch = `not sent, simulation reverted: ${e.shortMessage ?? e.message}`.slice(0, 600);
    console.log(state.launch);
  }
} else state.launch = 'done';
save();
fhe.dispose();
process.exit(0);

/** A salt whose token address ends in 7777, which Flap's Portal requires. */
function mineSalt() {
  const initCode = concatHex(['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', TOKEN_IMPL, '0x5af43d82803e903d91602b57fd5bf3']);
  for (let n = BigInt(Date.now()) << 32n; ; n++) {
    const salt = numberToHex(n, { size: 32 });
    if (getContractAddress({ opcode: 'CREATE2', from: PORTAL_TESTNET, salt, bytecode: initCode }).endsWith('7777')) return salt;
  }
}

/** The coprocessor needs a moment after a transaction before its results can be decrypted. */
async function retry(fn) {
  for (let n = 0; ; n++) {
    try {
      return await fn();
    } catch (e) {
      if (n >= 30) throw e;
      console.log('  not ready yet:', e.shortMessage ?? e.message?.slice(0, 120));
      await new Promise((r) => setTimeout(r, isLocal ? 200 : 6000));
    }
  }
}
