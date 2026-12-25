// A whole Flap launch priced in Flap's test dollar (an ERC-20 quote token) on BSC testnet, from creating the
// Launcher to redeeming the launched token. Safe to stop and re-run: progress is saved after every step.
//
//   npm run flap:launch [-- --minutes 30 --wait 20]
//     Public BSC testnet. Signs with the throwaway keys of `npm run wallets` (WALLETS_FILE=path to use another
//     file). Records to docs/evidence/flap-launch-testnet.json, which already holds our
//     finished run: set STATE_FILE=path for a run of your own. Exits with code 75 when Zama has not decrypted
//     within --wait minutes: run the same command again later.
//
//   REHEARSE=1 BSC_TESTNET_RPC=http://127.0.0.1:8597 npm run flap:launch
//     The same steps on a local fork of BSC testnet (`hardhat node --fork <rpc> --chain-id 97`), with no keys and
//     no tBNB. Flap's Portal, PancakeSwap, Zama's host contracts and the encryption of the bids are the real ones.
//     Decryption is NOT: Zama cannot decrypt for a fork, so the KMS signature check is replaced by a stub and the
//     cleartexts are computed here from the known bids.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  concatHex, encodeAbiParameters, formatEther, getContractAddress, keccak256, numberToHex, parseAbi, parseEther,
  parseEventLogs, toBytes,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { accounts, artifact, deployments, link, makeFhe, publicClient, RPC, walletFor } from './lib.mjs';

const PORTAL = '0x000042108465206185A077Edc3F3fd2b49060000';
const TOKEN_IMPL = '0x7777c57ff7dc441c1715b2e36fa581c48B782222';
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
// Flap's test dollar: 18 decimals, anyone can mint.
const QUOTE = '0x190C989D5665a0e404B444b53CAE9AbCfb600157';
const KMS_VERIFIER = '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB'; // ZamaConfig, chain 97
const LOTS = 1000n;
const TOKENS_FOR_SALE = 1_000_000_000n;
const TPL = TOKENS_FOR_SALE / LOTS;
const e = parseEther;
const SHIELD = e('8000'); // the same for every bidder, so wrapping says nothing about the bid

const rehearse = process.env.REHEARSE === '1';
const option = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : Number(process.argv[i + 1]);
};
const minutes = option('minutes', 30);
const waitMinutes = option('wait', 20);
// [bidder, rung, budget]. The raise is 3,000 to 12,000 at four prices; demand covers the supply at the second.
const PLAN = process.env.REHEARSE_BIDS && rehearse
  ? process.env.REHEARSE_BIDS.split(',').map((b, i) => [['ada', 'ben', 'cleo'][i], Number(b.split(':')[0]), e(b.split(':')[1])])
  : [['ada', 3, e('4500')], ['ben', 1, e('3000')], ['cleo', 0, e('6000')]];
const MIN_RAISE = rehearse && process.env.REHEARSE_MIN_RAISE ? e(process.env.REHEARSE_MIN_RAISE) : e('3000');

if (rehearse && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC)) throw new Error('REHEARSE=1 needs a local fork in BSC_TESTNET_RPC');
if (!rehearse && /127\.0\.0\.1|localhost/.test(RPC)) throw new Error('a local RPC needs REHEARSE=1');
if ((await publicClient.getChainId()) !== 97) throw new Error('not BSC testnet (chain 97)');

const file = process.env.STATE_FILE ?? fileURLToPath(new URL(
  rehearse ? '../cache/flap-launch-rehearsal.json' : '../docs/evidence/flap-launch-testnet.json', import.meta.url));
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {
  chain: 97, rehearsal: rehearse, quoteToken: QUOTE, steps: {}, pending: {},
};
if (state.rehearsal !== rehearse) throw new Error(`${file} belongs to the other mode`);
const save = () => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
};

const { deployer, ...bidders } = rehearse
  ? Object.fromEntries(['deployer', 'ada', 'ben', 'cleo'].map((r) => [r, privateKeyToAccount(keccak256(toBytes(`sotto-rehearsal-${r}`)))]))
  : accounts();

const abi = {
  sale: artifact('SottoSale').abi,
  launcher: artifact('flap/SottoLauncher', 'SottoLauncher').abi,
  wrappers: artifact('ConfidentialWrapper', 'ConfidentialWrapperFactory').abi,
  wrapper: artifact('ConfidentialWrapper').abi,
  token: parseAbi([
    'function mint(address,uint256)', 'function approve(address,uint256) returns (bool)',
    'function balanceOf(address) view returns (uint256)',
  ]),
  portal: parseAbi([
    'function newLauncher(address factory, bytes data) returns (address launcher)',
    'function launchQuoteConfig(uint8,address) view returns (bool enabled, uint256 quotePriceUsd)',
    'function quoteTokenCreationDisabled(address) view returns (bool)',
  ]),
  pair: parseAbi(['function getReserves() view returns (uint112, uint112, uint32)', 'function token0() view returns (address)',
    'event Sync(uint112 reserve0, uint112 reserve1)']),
};
const read = (address, a, functionName, args = []) => publicClient.readContract({ address, abi: a, functionName, args });
const rpc = (method, params) => publicClient.request({ method, params });

/** Sends once: the hash is saved before waiting, so a re-run waits for it instead of sending it again. `keep` picks
 *  what later steps need from the receipt; it is saved too, because public nodes drop old receipts. */
async function tx(label, send, keep = () => ({})) {
  if (state.steps[label]) return state.steps[label];
  let hash = state.pending[label];
  if (hash && !(await known(hash))) hash = undefined; // dropped
  if (!hash) {
    hash = await send();
    state.pending[label] = hash;
    save();
  }
  // A public RPC is many nodes, some of them a little behind: a few confirmations keep the next read from missing this.
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000, confirmations: rehearse ? 1 : 5 });
  delete state.pending[label];
  if (receipt.status !== 'success') {
    save();
    throw new Error(`${label} reverted: ${link(hash)}`);
  }
  state.steps[label] = { hash, gas: Number(receipt.gasUsed), ...(rehearse ? {} : { url: link(hash) }), ...keep(receipt) };
  save();
  console.log(label.padEnd(30), `gas ${String(receipt.gasUsed).padStart(8)}`, rehearse ? '' : link(hash));
  if (process.env.STOP_AFTER === label && rehearse) process.exit(75); // to rehearse resuming
  return state.steps[label];
}
/** Whether any node knows a transaction, asked more than once so that one lagging node does not cause a second send. */
async function known(hash) {
  for (let n = 0; n < 6; n++) {
    if (await publicClient.getTransaction({ hash }).catch(() => undefined)) return true;
    await new Promise((r) => setTimeout(r, rehearse ? 200 : 3_000));
  }
  return false;
}
/** Estimates first, so a call that would revert is never sent and costs nothing. */
const call = (label, who, address, a, functionName, args = [], keep = undefined) => tx(label, async () => {
  const request = { address, abi: a, functionName, args, account: who };
  const gas = await publicClient.estimateContractGas(request);
  return walletFor(who).writeContract({ ...request, gas: (gas * 13n) / 10n });
}, keep);
const deploy = (label, art, args) => tx(label, () =>
  walletFor(deployer).deployContract({ abi: art.abi, bytecode: art.bytecode, args }),
(receipt) => ({ contractAddress: receipt.contractAddress }));
const requestId = (a, eventName) => (receipt) =>
  ({ unwrapRequestId: parseEventLogs({ abi: a, logs: receipt.logs, eventName })[0].args.unwrapRequestId });

// 0. Preflight. Nothing is sent before these pass.
if (rehearse) {
  await rpc('evm_mine', []); // Hardhat will not run calls on the forked block itself for an unknown chain
  for (const a of [deployer, ...Object.values(bidders)]) await rpc('hardhat_setBalance', [a.address, numberToHex(e('1'))]);
}
if (!state.steps.launch) {
  const [enabled] = await read(PORTAL, abi.portal, 'launchQuoteConfig', [0, QUOTE]);
  if (!enabled || (await read(PORTAL, abi.portal, 'quoteTokenCreationDisabled', [QUOTE]))) {
    throw new Error('the Portal does not accept the quote token right now');
  }
}
const gasPrice = await publicClient.getGasPrice();
// Upper bounds from earlier testnet and fork runs, with room to spare.
const DEPLOYER_GAS = 36_000_000n;
const BIDDER_GAS = 4_500_000n;
const BIDDER_FUND = BIDDER_GAS * gasPrice * 2n > e('0.001') ? BIDDER_GAS * gasPrice * 2n : e('0.001');
if (!state.steps['SottoFactory']) {
  const have = await publicClient.getBalance({ address: deployer.address });
  const need = DEPLOYER_GAS * gasPrice + BIDDER_FUND * BigInt(PLAN.length);
  console.log(`deployer ${deployer.address}: has ${formatEther(have)} tBNB, needs about ${formatEther(need)}`);
  if (have < need) throw new Error('not enough tBNB on the deployer');
}

// 1. The confidential test dollar and the two factories.
const { wrappers } = deployments()[97];
if (BigInt(await read(wrappers, abi.wrappers, 'wrapperOf', [QUOTE])) === 0n) {
  await call('confidential test dollar', deployer, wrappers, abi.wrappers, 'getOrCreate', [QUOTE]);
}
state.cquote = await read(wrappers, abi.wrappers, 'wrapperOf', [QUOTE]);
const rate = await read(state.cquote, abi.wrapper, 'rate');
state.sottoFactory = (await deploy('SottoFactory', artifact('SottoFactory'), [state.cquote, wrappers])).contractAddress;
state.factory = (await deploy('SottoQuoteLauncherFactory',
  artifact('flap/SottoQuoteLauncherFactory', 'SottoQuoteLauncherFactory'), [state.sottoFactory, WBNB])).contractAddress;
save();

// 2. The Launcher, created through the Portal.
if (!state.launcher) {
  // Kept only while a creation is in flight, so a re-run after a long stop does not ask for a deadline in the past.
  if (!state.pending['Portal.newLauncher'] && !state.steps['Portal.newLauncher']) {
    state.closesAt = Number((await publicClient.getBlock()).timestamp) + minutes * 60;
  }
  const data = encodeAbiParameters(
    [{ type: 'tuple', components: ['string', 'string', 'string', 'uint256', 'uint256', 'uint256', 'uint16', 'uint256', 'uint256']
      .map((type) => ({ type })) }],
    [['Murmur', 'MURMUR', 'sotto-flap-testnet-quote', TOKENS_FOR_SALE, e('3000'), e('12000'), 4, MIN_RAISE, BigInt(state.closesAt)]],
  );
  ({ launcher: state.launcher } = await call('Portal.newLauncher', deployer, PORTAL, abi.portal, 'newLauncher',
    [state.factory, data],
    (receipt) => ({ launcher: parseEventLogs({ abi: abi.launcher, logs: receipt.logs, eventName: 'LauncherOpened' })[0].address })));
  save();
}
const { launcher } = state;
state.sale = await read(launcher, abi.launcher, 'sale');
save();
console.log('launcher', launcher, 'sale', state.sale);
const config = await read(state.sale, abi.sale, 'config');
const ladder = await read(state.sale, abi.sale, 'ladder');
const phase = async () => Number(await read(state.sale, abi.sale, 'phase'));
const [BIDDING, CLEARING, SETTLED] = [0, 1, 2];
const bidsOf = (who) => read(state.sale, abi.sale, 'bidsOf', [who.address]);

// 3. Sealed bids. Each bidder gets gas money, mints test dollars, wraps the same amount and bids.
for (const [name, rung, budget] of PLAN) {
  const who = bidders[name];
  if ((await bidsOf(who)).length > 0) continue;
  if ((await phase()) !== BIDDING || (await publicClient.getBlock()).timestamp >= config.closesAt) {
    console.log(`bidding closed before ${name} could bid`);
    break;
  }
  const have = await publicClient.getBalance({ address: who.address });
  if (!rehearse && have < BIDDER_FUND) {
    await tx(`${name}: gas money`, () => walletFor(deployer).sendTransaction({ to: who.address, value: BIDDER_FUND - have }));
  }
  await call(`${name}: mint`, who, QUOTE, abi.token, 'mint', [who.address, SHIELD]);
  await call(`${name}: approve`, who, QUOTE, abi.token, 'approve', [state.cquote, SHIELD]);
  await call(`${name}: wrap`, who, state.cquote, abi.wrapper, 'wrap', [who.address, SHIELD]);
  await call(`${name}: operator`, who, state.cquote, abi.wrapper, 'setOperator', [state.sale, Number(config.closesAt)]);
  await tx(`${name}: sealed bid`, async () => {
    const enc = await encrypt(who, rung, budget / rate);
    const request = { address: state.sale, abi: abi.sale, functionName: 'bid', args: [enc.rung, enc.budget, enc.proof], account: who };
    const gas = await publicClient.estimateContractGas(request);
    return walletFor(who).writeContract({ ...request, gas: (gas * 13n) / 10n });
  });
}

// What the contracts should compute, from the bids this script placed. The public run checks Zama's answers
// against it; the rehearsal has nothing else to answer with.
const placed = [];
for (const [name, rung, budget] of PLAN) {
  if ((await bidsOf(bidders[name])).length > 0) placed.push({ name, rung: Math.min(rung, ladder.length - 1), budget: budget / rate });
}
if (placed.length === 0) throw new Error('no bid was placed; start again with a new STATE_FILE');
const expected = clear(placed);

// 4. Close and certify.
if ((await phase()) === BIDDING) {
  if (rehearse && (await publicClient.getBlock()).timestamp < config.closesAt) {
    await rpc('evm_setNextBlockTimestamp', [numberToHex(config.closesAt)]);
    await rpc('evm_mine', []);
  }
  while ((await publicClient.getBlock()).timestamp < config.closesAt) {
    console.log('waiting for bidding to close…');
    await new Promise((r) => setTimeout(r, 15_000));
  }
  await call('close', deployer, state.sale, abi.sale, 'close');
}
if ((await phase()) === CLEARING) {
  const handles = await read(state.sale, abi.sale, 'certificateHandles');
  const { values, proof } = await decrypt([...handles], [BigInt(expected.rung), expected.demandAt, expected.demandAbove]);
  await call('finalize', deployer, state.sale, abi.sale, 'finalize', [Number(values[0]), values[1], values[2], proof]);
}
if ((await phase()) !== SETTLED) throw new Error('the sale did not settle (under its minimum raise, or voided)');
const certificate = await read(state.sale, abi.sale, 'certificate');
// Anyone may bid in a public sale. Then the totals are not this script's alone, and only the certificate counts.
state.strangerBids = Number(await read(state.sale, abi.sale, 'bidCount')) - placed.length;
if (state.strangerBids > 0) console.log(`${state.strangerBids} bid(s) from other wallets are in this sale`);
else if (certificate.demandAt !== expected.demandAt || certificate.demandAbove !== expected.demandAbove) {
  throw new Error('the certificate does not match the bids this script placed');
}
state.certificate = Object.fromEntries(Object.entries(certificate).map(([k, v]) => [k, String(v)]));
const proceeds = await read(launcher, abi.launcher, 'proceeds');
state.proceeds = String(proceeds);
save();

// 5. Move the raise to the Launcher as plain test dollars.
const stage = async () => Number(await read(launcher, abi.launcher, 'stage'));
if ((await stage()) === 0 && (await read(QUOTE, abi.token, 'balanceOf', [launcher])) < proceeds) {
  const { unwrapRequestId } = await call('unwrapProceeds', deployer, launcher, abi.launcher, 'unwrapProceeds', [],
    requestId(abi.launcher, 'ProceedsUnwrapping'));
  await finishUnwrap('finalizeUnwrap (raise)', state.cquote, unwrapRequestId, proceeds / rate);
}

// 6. Launch. Simulated by the estimate first, so a refusal by the Portal costs nothing.
if ((await stage()) === 0) {
  // The pair's last Sync in the launch itself: the opening reserves, whatever is traded afterwards.
  await call('launch', deployer, launcher, abi.launcher, 'launch', [mineSalt()], (receipt) => {
    const [{ args }] = parseEventLogs({ abi: abi.launcher, logs: receipt.logs, eventName: 'Launched' });
    const { reserve0, reserve1 } = parseEventLogs({ abi: abi.pair, logs: receipt.logs, eventName: 'Sync' })
      .filter((l) => l.address.toLowerCase() === args.pool.toLowerCase()).at(-1).args;
    return { openingReserves: [String(reserve0), String(reserve1)] };
  });
}
const token = await read(launcher, abi.launcher, 'token');
const pool = await read(launcher, abi.launcher, 'pool');
// Without a launch of our own (anyone may call it), the reserves now are the best there is.
const [r0, r1] = state.steps.launch?.openingReserves.map(BigInt) ?? await read(pool, abi.pair, 'getReserves');
const token0 = await read(pool, abi.pair, 'token0');
const [tokenReserve, quoteReserve] = token0.toLowerCase() === token.toLowerCase() ? [r0, r1] : [r1, r0];
const certified = (certificate.price * rate) / TPL; // quote units per whole token
const opening = (quoteReserve * 10n ** 18n) / tokenReserve;
if (!state.launch) {
  if (quoteReserve !== proceeds || opening < certified || opening - certified > 1n) {
    throw new Error(`the pool did not open at the certified price: opened at ${opening}, certified ${certified}`);
  }
  state.launch = {
    token, pool, quoteReserve: String(quoteReserve), tokenReserve: String(tokenReserve),
    openingPrice: String(opening), certifiedPrice: String(certified),
  };
  save();
  console.log('pool', pool, 'holds', formatEther(quoteReserve), 'test dollars and', formatEther(tokenReserve), 'tokens');
  console.log('opening price', String(opening), 'certified', String(certified), '(quote units per token)');
}

// 7. Claim, and for winners: unwrap the voucher and redeem it for the launched token.
const sale = await read(state.sale, abi.sale, 'config');
const voucher = await read(launcher, abi.launcher, 'voucher');
for (const { name, rung, budget } of placed) {
  const who = bidders[name];
  const [bidId] = await bidsOf(who);
  if (!(await read(state.sale, abi.sale, 'getBid', [bidId])).claimed) {
    await call(`${name}: claim`, who, state.sale, abi.sale, 'claim', [bidId]);
  }
  const vouchers = (spend(rung, budget) * sale.lotUnits) / certificate.price; // voucher wrapper units
  if (vouchers === 0n || state.steps[`${name}: redeem`]) continue;
  const label = `${name}: unwrap voucher`;
  if (!state.steps[label]) {
    const handle = await read(sale.saleToken, abi.wrapper, 'confidentialBalanceOf', [who.address]);
    await call(label, who, sale.saleToken, abi.wrapper, 'unwrap', [who.address, who.address, handle],
      requestId(abi.wrapper, 'UnwrapRequested'));
  }
  const id = state.steps[label].unwrapRequestId;
  await finishUnwrap(`${name}: finalizeUnwrap (voucher)`, sale.saleToken, id, vouchers);
  const amount = await read(voucher, abi.token, 'balanceOf', [who.address]);
  await call(`${name}: approve voucher`, who, voucher, abi.token, 'approve', [launcher, amount]);
  await call(`${name}: redeem`, who, launcher, abi.launcher, 'redeem', [amount]);
  console.log(`${name} now holds`, formatEther(await read(token, abi.token, 'balanceOf', [who.address])), 'tokens');
}
state.done = true;
save();
console.log(rehearse ? 'rehearsal complete (decryption was stood in)' : 'complete', '->', file);
process.exit(0);

/** Encryption downloads Zama's public key first, a large file that a slow line can drop: try a few times. */
async function encrypt(who, rung, budget) {
  for (let n = 1; ; n++) {
    let fhe;
    try {
      fhe = await makeFhe(who);
      return await fhe.encryptBid(state.sale, who.address, rung, budget);
    } catch (error) {
      if (n >= 4) throw error;
      console.log('  encryption failed, trying again:', error.cause?.message ?? error.message?.slice(0, 160));
      await new Promise((r) => setTimeout(r, 10_000));
    } finally {
      fhe?.dispose();
    }
  }
}

/** Zama signs cleartexts only for what is really on chain, and may take a while. */
async function decrypt(handles, rehearsalValues) {
  if (rehearse) {
    if (process.env.REHEARSE_NOT_READY === '1') giveUp('rehearsing a decryption that is not ready');
    // Only now, after the bids were encrypted: every KMS signature check on the fork says yes.
    await rpc('hardhat_setCode', [KMS_VERIFIER, '0x600160005260206000f3']);
    return { values: rehearsalValues, proof: '0x' };
  }
  const fhe = await makeFhe(deployer);
  const until = Date.now() + waitMinutes * 60_000;
  for (;;) {
    try {
      const out = await Promise.race([fhe.decryptPublic(handles), new Promise((_, no) => {
        setTimeout(() => no(new Error('no answer in time')), Math.max(until - Date.now(), 1_000)).unref();
      })]);
      fhe.dispose();
      return out;
    } catch (error) {
      const reason = error.shortMessage ?? error.message?.slice(0, 160);
      if (Date.now() > until) giveUp(reason);
      console.log('  decryption not ready yet:', reason);
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }
}

function giveUp(reason) {
  save();
  console.log(`decryption is not ready (${reason}). Progress is saved: run the same command again later.`);
  process.exit(75);
}

async function finishUnwrap(label, wrapper, id, rehearsalValue) {
  if (state.steps[label]) return;
  if (!state.pending[label] && BigInt(await read(wrapper, abi.wrapper, 'unwrapRequester', [id])) === 0n) return; // done by someone else
  const out = await decrypt([id], [rehearsalValue]);
  await call(label, deployer, wrapper, abi.wrapper, 'finalizeUnwrap', [id, out.values[0], out.proof]);
}

/** The clearing rule of SottoSale.close, on cleartext. */
function clear(bids) {
  const demand = ladder.map((_, k) => bids.reduce((sum, b) => (b.rung >= k ? sum + b.budget : sum), 0n));
  let rung = -1;
  ladder.forEach((price, k) => { if (demand[k] >= LOTS * price) rung = k; });
  return rung < 0
    ? { rung: 0, demandAt: demand[0], demandAbove: 0n }
    : { rung, demandAt: demand[rung], demandAbove: demand[rung + 1] ?? 0n };
}

/** The allocation rule of SottoSale._spendOf, on cleartext. */
function spend(rung, budget) {
  const { demandAt, demandAbove, raised } = certificate;
  const k = certificate.rung;
  if (demandAt === raised) return rung >= k ? budget : 0n;
  if (demandAbove >= raised) return rung > k ? (budget * raised) / demandAbove : 0n;
  if (rung > k) return budget;
  return rung === k ? (budget * (raised - demandAbove)) / (demandAt - demandAbove) : 0n;
}

/** A salt whose token address ends in 7777, which Flap's Portal requires. */
function mineSalt() {
  const initCode = concatHex(['0x3d602d80600a3d3981f3363d3d373d3d3d363d73', TOKEN_IMPL, '0x5af43d82803e903d91602b57fd5bf3']);
  for (let n = BigInt(Date.now()) << 32n; ; n++) {
    const salt = numberToHex(n, { size: 32 });
    if (getContractAddress({ opcode: 'CREATE2', from: PORTAL, salt, bytecode: initCode }).endsWith('7777')) return salt;
  }
}
