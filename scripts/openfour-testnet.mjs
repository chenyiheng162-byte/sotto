// A sealed Sotto round followed by an OpenFour launch, end to end, on BSC testnet (chain 97).
//
//   npm ci && npm --prefix web ci && npm run compile
//   node scripts/openfour-testnet.mjs --fork      # rehearsal on a local fork: no keys, no funds
//   node scripts/openfour-testnet.mjs --fork --keys   # the same, but funded and signed the way the public run is
//   node scripts/openfour-testnet.mjs --check     # public testnet, read only: who needs how much tBNB
//   node scripts/openfour-testnet.mjs             # public testnet; run again after any interruption
//
// The OpenFour Core and Registry used here are OUR OWN copy, deployed with OpenFour's fork tool
// (four-meme-community/openfour-docs, pinned below). Nothing is registered with OpenFour.
//
// Steps: deploy the copy -> register SottoCurveModule and a preset -> open a sealed sale -> create the OpenFour token ->
// a buy is refused on chain -> three sealed bids -> close and finalize -> buy out -> migration to PancakeSwap.
//
// On the public testnet every transaction is signed and its hash written to docs/evidence/openfour-testnet.json before it
// is sent, so a second run finds (or sends again) the very same transaction and carries on. Zama's testnet gateway can take a long time to decrypt: the
// script stops after --wait minutes and the next run picks up there (the sale allows 7 days).
//
// The fork rehearsal has one stand-in. Zama's gateway cannot see a local fork, so no KMS signature exists for it: the
// script replaces the KMSVerifier on the fork with a stub and types in the certificate of the known bids. The bids are
// still encrypted by the live relayer and the sale's own arithmetic runs; the settlement itself is SIMULATED.
//
// docs/evidence/openfour-testnet.json in the repository is our finished run. Move it away before a public run of your own.
//
// Options: --minutes N (bidding window, default 20), --wait N (minutes to wait for decryption, default 30),
// --new-sale (replace a sale that can no longer be completed; ignored while the current one can), --stop-after NAME (stop after that transaction), BSC_TESTNET_RPC (a local URL means: a fork).
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createTestClient, encodeAbiParameters, encodeDeployData,
  encodeFunctionData, encodePacked, formatEther, formatUnits, http, keccak256, parseAbi, parseEther, parseEventLogs, parseUnits, toHex, zeroAddress, zeroHash,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const DOCS_REPO = 'https://github.com/four-meme-community/openfour-docs.git';
const DOCS_COMMIT = '079a45e';
const PUBLIC_RPC = 'https://bsc-testnet.publicnode.com';
// Zama's KMSVerifier on BSC testnet (ZamaConfig). Only the fork rehearsal touches it.
const KMS_VERIFIER = '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB';

// Whole USDC per 1M tokens. Whole numbers, so that the price of one token is a whole number of USDC's 6-decimal units
// and the public round does not round it up.
const LADDER = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => BigInt(n) * 1_000_000n);
const LOTS = 200n; // 1M tokens each
// [name, rung, budget in USDC]: demand covers all 200 lots at 2 per lot and not at 3.
const PLAN = [['ada', 7, 150n], ['ben', 3, 100n], ['cleo', 1, 200n]];
const CERTIFICATE = { rung: 1, demandAt: 450_000_000n, demandAbove: 250_000_000n }; // used by the rehearsal only
// Floats, in gas units, priced at the node's gas price: about twice what a run uses (docs/OPENFOUR-TESTNET.md).
const BIDDER_GAS_UNITS = 5_000_000n; // one bidder uses about 2.2M
const OPERATOR_GAS_UNITS = 60_000_000n; // the rest about 23M, plus the three bidder floats

const flag = (name) => process.argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const minutes = Number(opt('minutes', 20));
const waitMinutes = Number(opt('wait', 30));
const stopAfter = opt('stop-after');

const root = fileURLToPath(new URL('..', import.meta.url));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- network -------------------------------------------------------------------------------------------------------
let rpc = process.env.BSC_TESTNET_RPC ?? PUBLIC_RPC;
const ownFork = flag('fork');
if (ownFork) {
  const port = await new Promise((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => done(port));
    });
  });
  const node = spawn(`${root}node_modules/.bin/hardhat`,
    ['node', '--fork', process.env.FORK_URL ?? PUBLIC_RPC, '--chain-id', '97', '--port', String(port)], { cwd: root, stdio: 'ignore' });
  process.on('exit', () => node.kill());
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));
  rpc = `http://127.0.0.1:${port}`;
}
const onFork = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(rpc);
process.env.BSC_TESTNET_RPC = rpc;
delete process.env.CHAIN;
const { accounts, artifact, chain, deployments, erc20Abi, makeFhe, USDC, CUSDC } = await import('./lib.mjs');
// Longer timeouts than the shared clients: estimating the buy that migrates takes a while, above all on a fork.
const transport = http(rpc, { timeout: 180_000 });
const publicClient = createPublicClient({ chain, transport, pollingInterval: onFork ? 200 : 1500 });

for (let i = 0; ; i++) {
  try {
    if ((await publicClient.getChainId()) !== 97) throw new Error('this script only runs on chain 97');
    break;
  } catch (e) {
    if (i > 100 || /chain 97/.test(e.message)) throw e;
    await pause(500);
  }
}
const testClient = onFork ? createTestClient({ chain, mode: 'hardhat', transport }) : undefined;

// ---- state ---------------------------------------------------------------------------------------------------------
const file = onFork
  ? `${root}${ownFork ? 'docs/evidence/openfour-testnet-rehearsal.json' : 'cache/openfour-testnet-fork.json'}`
  : `${root}docs/evidence/openfour-testnet.json`;
const fresh = () => ({
  note: onFork
    ? 'REHEARSAL on a local fork of BSC testnet. None of these transactions exist on a public chain. Settlement is SIMULATED.'
    : 'BSC testnet. OpenFour Core and Registry are our own copy, deployed with OpenFour\'s fork tool. Not registered with OpenFour.',
  openfourDocs: `${DOCS_REPO.replace('.git', '')}/tree/${DOCS_COMMIT}`,
  startedAt: new Date().toISOString(), tx: {}, checks: {},
});
// A rehearsal on the script's own fork always starts again: the fork is gone when the script exits.
const state = !ownFork && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fresh();
// The signed transactions themselves, kept out of the evidence, so that one that never reached the chain can be sent again.
const rawFile = `${root}cache/openfour-testnet-raw-${ownFork ? 'rehearsal' : onFork ? 'fork' : 'public'}.json`;
const raws = !ownFork && existsSync(rawFile) ? JSON.parse(readFileSync(rawFile, 'utf8')) : {};
const save = () => {
  if (flag('check')) return;
  for (const f of [file, rawFile]) mkdirSync(dirname(f), { recursive: true });
  writeFileSync(rawFile, JSON.stringify(raws));
  writeFileSync(file, `${JSON.stringify(state, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2)}\n`);
};
const check = (name, value) => {
  state.checks[name] = value;
  console.log('  ', name, JSON.stringify(value));
  save();
};

// ---- keys ----------------------------------------------------------------------------------------------------------
// The operator owns our OpenFour copy. It has its own throwaway key, so OpenFour's fork tool never sees the keys in
// .secrets/wallets.json. Bidder keys are derived from it. The rehearsal uses public, fork-only keys.
const realKeys = !onFork || flag('keys'); // --keys rehearses the .secrets/ and funding path on a fork
let operatorKey;
if (!realKeys) operatorKey = keccak256(toHex('sotto openfour fork rehearsal'));
else {
  const keyFile = `${root}.secrets/openfour-operator.json`;
  if (!existsSync(keyFile)) {
    mkdirSync(`${root}.secrets`, { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, JSON.stringify({ operator: generatePrivateKey() }), { mode: 0o600 });
    chmodSync(keyFile, 0o600);
  }
  operatorKey = JSON.parse(readFileSync(keyFile, 'utf8')).operator;
}
const operator = privateKeyToAccount(operatorKey);
const bidders = Object.fromEntries(PLAN.map(([n]) =>
  [n, privateKeyToAccount(keccak256(encodePacked(['bytes32', 'string'], [operatorKey, n])))]));

if (!realKeys) for (const a of [operator, ...Object.values(bidders)]) {
  if (!(await publicClient.getBalance({ address: a.address }))) await testClient.setBalance({ address: a.address, value: parseEther('1') });
}
// With --keys on a fork, only the deployer gets play money, as if it had been to a faucet.
if (realKeys && onFork && existsSync(`${root}.secrets/wallets.json`)) {
  await testClient.setBalance({ address: accounts().deployer.address, value: parseEther('1') });
}

/** Tops the operator up from .secrets/wallets.json (the deployer) if it is there. */
async function fund() {
  const have = await publicClient.getBalance({ address: operator.address });
  const float = OPERATOR_GAS_UNITS * gasPrice;
  console.log(`gas price ${formatUnits(gasPrice, 9)} gwei; operator ${operator.address} holds ${formatEther(have)} tBNB of a ${formatEther(float)} float`);
  // A new run starts with the whole float; a resumed one is topped up only when it is down to half.
  if ((state.finishedAt && !flag('new-sale')) || have >= (Object.keys(state.tx).length ? float / 2n : float)) return;
  const need = float - have;
  if (!existsSync(`${root}.secrets/wallets.json`)) throw new Error(`send ${formatEther(need)} tBNB to ${operator.address} and run again`);
  const { deployer } = accounts();
  const balance = await publicClient.getBalance({ address: deployer.address });
  console.log(`deployer ${deployer.address} holds ${formatEther(balance)} tBNB, sends ${formatEther(need)}`);
  if (flag('check')) return;
  if (balance <= need) throw new Error('the deployer does not hold enough tBNB');
  const n = Object.keys(state.tx).filter((k) => k.startsWith('fund:')).length + 1;
  await step(`fund:${n}`, 'test BNB for the operator', () => ({ account: deployer, to: operator.address, value: need }));
}

// ---- transactions --------------------------------------------------------------------------------------------------
/** The receipt, if the node has one. */
const receiptOf = (hash) => publicClient.getTransactionReceipt({ hash }).catch((e) => {
  if (e.name === 'TransactionReceiptNotFoundError') return undefined;
  throw e;
});
/** Broadcast a signed transaction, or broadcast it again. Returns false if the chain can no longer include it. */
async function broadcast(hash) {
  if (await receiptOf(hash)) return true;
  if (!raws[hash]) return true; // nothing to send again, only to wait for
  try {
    await publicClient.sendRawTransaction({ serializedTransaction: raws[hash] });
  } catch (e) {
    const text = `${e.details ?? ''} ${e.message}`;
    if (/already known|already imported|known transaction/i.test(text)) return true;
    // Either it was mined (hardhat also answers a reverted transaction with an error), or the node refused it.
    for (let i = 0; i < (onFork ? 1 : 5); i++) {
      if (await receiptOf(hash)) return true;
      if (!onFork) await pause(2000);
    }
    if (/nonce too low|nonce.*(used|expected)|insufficient funds|underpriced/i.test(text)) {
      console.log('  not accepted:', e.details ?? e.shortMessage);
      return false;
    }
    throw e; // a network error: it may have been sent. The record stays, and the next run looks again.
  }
  return true;
}
/**
 * Send once, ever. `build` returns { account, to, data, value, gas }. The transaction is signed and its hash saved before
 * it is sent. `expect` is 'success' or 'reverted'. One with the wrong outcome is moved aside, so the next run replaces it.
 */
async function step(key, label, build, expect = 'success') {
  for (let attempt = 1; ; attempt++) {
    if (!state.tx[key]) {
      try {
        const { account, ...request } = await build();
        const prepared = await publicClient.prepareTransactionRequest({ account, chain, ...request });
        const raw = await account.signTransaction(prepared);
        const hash = keccak256(raw);
        raws[hash] = raw;
        state.tx[key] = { label, hash };
        save();
      } catch (e) {
        // Public nodes sit behind a load balancer, and one of them can be a block behind the last transaction.
        if (onFork || attempt >= 3) throw e;
        console.log('  trying again:', e.shortMessage ?? e.message);
        await pause(4000);
        continue;
      }
    }
    if (await broadcast(state.tx[key].hash)) break;
    delete state.tx[key];
    save();
    if (attempt >= 3) throw new Error(`${label}: the node keeps refusing the transaction`);
    await pause(onFork ? 200 : 4000);
  }
  const t = state.tx[key];
  const receipt = await publicClient.waitForTransactionReceipt({ hash: t.hash, timeout: 300_000 });
  if (receipt.status !== expect) {
    (state.failed ??= []).push({ ...t, status: receipt.status, gas: Number(receipt.gasUsed) });
    delete state.tx[key];
    save();
    throw new Error(`${label}: expected ${expect}, got ${receipt.status} (${t.hash})`);
  }
  Object.assign(t, { status: receipt.status, gas: Number(receipt.gasUsed), block: Number(receipt.blockNumber) });
  if (!onFork) t.url = `https://testnet.bscscan.com/tx/${t.hash}`;
  delete raws[t.hash];
  save();
  console.log(label.padEnd(44), receipt.status.padEnd(8), `gas ${String(receipt.gasUsed).padStart(8)}`, t.url ?? t.hash);
  if (stopAfter && (key === stopAfter || key.startsWith(`${stopAfter}:`))) {
    console.log(`stopped after ${key}`);
    process.exit(0);
  }
  return receipt;
}
/** Contract call with an estimated gas limit and a margin. */
async function write({ account, address, abi, functionName, args }) {
  const gas = await publicClient.estimateContractGas({ account, address, abi, functionName, args });
  return { account, to: address, data: encodeFunctionData({ abi, functionName, args }), gas: (gas * 12n) / 10n };
}
const call = (key, label, account, address, abi, functionName, args = []) =>
  step(key, label, () => write({ account, address, abi, functionName, args }));
const deploy = (key, label, art, args) => step(key, label, () =>
  ({ account: operator, data: encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args }) }));
const read = (address, abi, functionName, args = []) => publicClient.readContract({ address, abi, functionName, args });

/** Seconds. A quiet fork only mines on demand, so its last block can be old: go by the later of the two clocks. */
const clock = async () => Math.max(Number((await publicClient.getBlock()).timestamp), Date.now() / 1000);

const sotto = deployments()['97'];
const art = {
  module: artifact('openfour/SottoCurveModule', 'SottoCurveModule'),
  validator: artifact('openfour/SottoPresetValidator', 'SottoPresetValidator'),
  sale: artifact('SottoSale'),
  factory: artifact('SottoFactory'),
  token: artifact('LaunchToken'),
};

// The module we register is the one already on testnet. Check that it is this repository's code.
async function checkModule() {
  const onChain = await publicClient.getCode({ address: sotto.curveModule });
  const mask = (code) => {
    let hex = code.slice(2);
    for (const refs of Object.values(art.module.immutableReferences ?? {})) {
      for (const { start, length } of refs) hex = hex.slice(0, start * 2) + '0'.repeat(length * 2) + hex.slice((start + length) * 2);
    }
    return hex.toLowerCase();
  };
  const same = mask(onChain ?? '0x') === mask(art.module.deployedBytecode);
  const factory = await read(sotto.curveModule, art.module.abi, 'factory');
  if (!same || factory.toLowerCase() !== sotto.factory.toLowerCase()) {
    throw new Error(`${sotto.curveModule} is not the SottoCurveModule compiled here for factory ${sotto.factory}`);
  }
  check('deployed SottoCurveModule matches the compiled code, immutables aside', true);
}

// ---- 1. our own copy of OpenFour -----------------------------------------------------------------------------------
const docs = `${root}cache/openfour-docs`;
function fetchDocs() {
  if (!existsSync(`${docs}/.git`)) execFileSync('git', ['clone', '-q', DOCS_REPO, docs], { stdio: 'inherit' });
  execFileSync('git', ['-C', docs, 'checkout', '-q', DOCS_COMMIT], { stdio: 'inherit' });
  const forkTool = `${docs}/developer/fork-deploy`;
  if (!existsSync(`${forkTool}/node_modules`)) {
    execFileSync('npm', ['ci', '--workspaces=false', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: forkTool, stdio: 'inherit' });
  }
  return forkTool;
}

async function deployOpenFour(forkTool) {
  if (state.openfour && (await publicClient.getCode({ address: state.openfour.core }))) return state.openfour;
  // OpenFour's fork tool, unchanged. Its address list is trimmed to the one preset used here, which keeps the Stock4
  // sandbox out. It is not resumable: if it stops halfway, the next run deploys a new copy.
  const list = JSON.parse(readFileSync(`${forkTool}/source/bsctestnet.json`));
  delete list.stock4Sih;
  list.presets = { bondingV1: list.presets.bondingV1 };
  writeFileSync(`${root}cache/openfour-source.json`, JSON.stringify(list));
  const hashes = [];
  if (onFork) await testClient.setAutomine(false);
  const tool = spawn(process.execPath, ['fork-from-chain.js'], {
    cwd: forkTool,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, RPC_URL: rpc, DEPLOYER_PRIVATE_KEY: operatorKey,
      SOURCE_DEPLOYMENT: `${root}cache/openfour-source.json` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let exit;
  let out = '';
  process.on('exit', () => tool.kill());
  tool.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
  tool.on('error', () => { exit = -1; });
  tool.on('close', (code) => { exit = code ?? -1; });
  while (exit === undefined) {
    // ethers caches the nonce for 250 ms, so on an instant chain each transaction is mined only after 400 ms.
    if (onFork && (await publicClient.getBlock({ blockTag: 'pending' })).transactions.length) {
      await pause(400);
      await testClient.mine({ blocks: 1 });
    }
    await pause(100);
  }
  if (onFork) await testClient.setAutomine(true);
  // Every transaction the tool sends is printed as tx=0x…
  hashes.push(...[...out.matchAll(/\btx=(0x[0-9a-fA-F]{64})/g)].map((m) => m[1]));
  if (exit !== 0) throw new Error(`OpenFour's fork tool failed (exit ${exit})`);
  const result = JSON.parse(readFileSync(`${forkTool}/out/fork-deployment.json`));
  let gas = 0n;
  for (const hash of hashes) gas += (await publicClient.getTransactionReceipt({ hash })).gasUsed;
  const { core, registry, tools } = result.addresses;
  state.openfour = { core, registry, tools, bondingV1: result.presets.bondingV1, deployGas: Number(gas), deployTxs: hashes };
  save();
  return state.openfour;
}

/** --new-sale: keeps the OpenFour copy and the preset; opens another sale, another token and another early buy. */
async function replaceSale() {
  if (!state.sale) return;
  const [phase, bids, config] = await Promise.all(['phase', 'bidCount', 'config'].map((f) => read(state.sale, art.sale.abi, f)));
  const now = await clock();
  const closesAt = Number(config.closesAt);
  const allBids = Number(bids) === PLAN.length;
  const usable = [
    allBids || now < closesAt - 30, // Bidding
    allBids && now < closesAt + 6 * 3600, // Clearing: give Zama six hours
    allBids && state.tx.createToken && state.tx.earlyBuy, // Settled
    false, // Failed
  ][Number(phase)];
  if (usable) return console.log(`--new-sale ignored: ${state.sale} can still be completed`);
  const tx = {};
  for (const key of Object.keys(state.tx)) {
    if (['openSale', 'createToken', 'earlyBuy', 'buyFirst', 'buyRest', 'migrate'].includes(key) || key.endsWith(state.sale)) {
      tx[key] = state.tx[key];
      delete state.tx[key];
    }
  }
  (state.abandonedSales ??= []).push({ sale: state.sale, token: state.token, tx });
  for (const key of ['sale', 'token', 'vault', 'tokenCurveModule', 'earlyBuy', 'settlement', 'finishedAt', 'gas']) delete state[key];
  save();
}

// ---- the run -------------------------------------------------------------------------------------------------------
const gasPrice = await publicClient.getGasPrice();
await checkModule();
if (!flag('check')) {
  // Transactions an earlier run signed but did not see mined. Settle them first: later steps look at the chain, find the
  // work done and would never come back for the receipt.
  for (const [key, t] of Object.entries(state.tx)) {
    if (!t.status) await step(key, t.label, () => { throw new Error(`${t.label} was dropped; run again`); }, key === 'earlyBuy' ? 'reverted' : 'success');
  }
  if (flag('new-sale')) await replaceSale();
}
if (realKeys) await fund();
if (flag('check')) {
  console.log('Nothing was sent.');
  process.exit(0);
}
const forkTool = fetchDocs();
const of = await deployOpenFour(forkTool);
console.log('our OpenFour copy: core', of.core, 'registry', of.registry);

const docsAbi = (name) => {
  const json = JSON.parse(readFileSync(`${docs}/scripts/abi/${name}.json`));
  return Array.isArray(json) ? json : json.abi;
};
const errors = docsAbi('IOpenFourErrors').filter((x) => x.type === 'error');
const withErrors = (abi) => [...abi.filter((x) => x.type !== 'error'), ...errors];
const registryAbi = withErrors(docsAbi('OpenFourRegistry'));
const coreAbi = withErrors(docsAbi('OpenFourCore'));
const toolsAbi = withErrors(docsAbi('OpenFourTools'));
const vaultAbi = parseAbi([
  'function remainingForSale() view returns (uint256)',
  'function totalRaised() view returns (uint256)',
  'function phase() view returns (uint8)',
  'function isSoldOut() view returns (bool)',
]);

// ---- 2. module, validator, preset ----------------------------------------------------------------------------------
const moduleKey = keccak256(toHex('module.curve.sotto_clearing'));
const presetId = 20270115001n;
await call('registerModule', 'register SottoCurveModule', operator, of.registry, registryAbi, 'upsertModule', [moduleKey, sotto.curveModule, 2, {
  moduleId: moduleKey, version: '1.0.0', name: 'SottoCurveModule', description: 'Curve priced by a sealed Sotto round',
  author: operator.address, feeShareBps: 0,
}, true]);
const validator = (await deploy('validator', 'deploy SottoPresetValidator', art.validator, [sotto.factory])).contractAddress;
const bonding = await read(of.registry, registryAbi, 'getPreset', [BigInt(of.bondingV1)]);
await call('registerPreset', 'register preset (Bonding V1 + Sotto curve)', operator, of.registry, registryAbi, 'upsertPreset', [
  { ...bonding, id: presetId, name: 'Sotto sealed round', curveModuleId: moduleKey, validator, author: operator.address },
]);
Object.assign(state, { validator, curveModule: sotto.curveModule, sottoFactory: sotto.factory, presetId: String(presetId), quote: USDC, operator: operator.address });

// ---- 3. a new sealed sale, then the OpenFour token priced by it -----------------------------------------------------
const opened = await step('openSale', 'open sealed sale', async () => {
  const now = (await publicClient.getBlock()).timestamp;
  state.closesAt = Number(now) + minutes * 60;
  return write({
    account: operator, address: sotto.factory, abi: art.factory.abi, functionName: 'launch',
    args: ['Murmur', 'MURMUR', 1_000_000_000n, {
      lots: LOTS, tokensPerLot: 1_000_000n, minRaise: 0n, opensAt: 0, closesAt: state.closesAt, ladder: LADDER,
      metadata: 'sotto-openfour-testnet',
    }],
  });
});
const sale = parseEventLogs({ abi: art.factory.abi, logs: opened.logs, eventName: 'SaleCreated' })[0].args.sale;
state.sale = sale;
const phase = async () => Number(await read(sale, art.sale.abi, 'phase'));
const PHASES = ['Bidding', 'Clearing', 'Settled', 'Failed'];

const supply = parseUnits('10000', 6);
await call('mintQuote', 'mint test USDC for the public round', operator, USDC, erc20Abi, 'mint', [operator.address, supply]);
await call('approveQuote', 'approve USDC to our Core', operator, USDC, erc20Abi, 'approve', [of.core, supply]);

// 100M tokens for sale and 98M for the pool: with the 2% migration fee the pool opens at the certified price.
const amounts = { maxSupply: parseUnits('198000000', 18), saleAmount: parseUnits('100000000', 18) };
const schemas = await read(of.tools, toolsAbi, 'getPresetEncodeSchemas', [presetId]);
function encodeParams(schema, form) {
  if (!schema.params.length) return '0x';
  const values = schema.params.map((p) => {
    const raw = String(form[p.name] ?? p.defaultValue ?? '').trim();
    if (p.abiType === 'bool') return raw === 'true' || raw === '1';
    if (p.abiType === 'address') return raw || zeroAddress;
    if (p.abiType === 'string') return raw;
    if (p.abiType === 'bytes32') return raw || zeroHash;
    if (p.abiType === 'bytes') return raw || '0x';
    if (raw === '' && !p.optional) throw new Error(`missing parameter ${p.name}`);
    return Number(p.decimals) > 0 ? parseUnits(raw || '0', Number(p.decimals)) : BigInt(raw || '0');
  });
  return encodeAbiParameters([{ type: 'tuple', components: schema.params.map((p) => ({ type: p.abiType })) }], [values]);
}
const created = await step('createToken', 'create the OpenFour token', async () => {
  if ((await phase()) >= 2) throw new Error('the sale is already settled; run again with --new-sale');
  state.declaredRaise = await read(validator, art.validator.abi, 'raiseFor', [sale, amounts.saleAmount, 6, 0]);
  const form = { sale, quoteDecimals: '6', premiumBps: '0' };
  const [token, vault, curve, trade, migrate, custom] = schemas;
  const createArgs = encodeAbiParameters(
    [{ type: 'tuple', components: [
      { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
      { type: 'bool' }, { type: 'address' },
      { type: 'tuple', components: [
        { type: 'string' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' },
        { type: 'uint256' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes' }, { type: 'bytes' },
        { type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' }, { type: 'bytes' },
      ] },
    ] }],
    [[
      BigInt(Date.now()), presetId, (await publicClient.getBlock()).timestamp + 3600n, 0n, 0n, false, zeroAddress,
      [
        'OPEN', 'OPEN', '', amounts.maxSupply, amounts.saleAmount, BigInt(state.declaredRaise), USDC, zeroHash,
        ...[token, vault, curve, trade, migrate, custom].map((s) => encodeParams(s, form)),
      ],
    ]],
  );
  const digest = keccak256(encodePacked(['string', 'uint256', 'address', 'bytes32'],
    ['createOpenFourToken', 97n, operator.address, keccak256(createArgs)]));
  const signature = await operator.signMessage({ message: { raw: digest } });
  return write({ account: operator, address: of.core, abi: coreAbi, functionName: 'createToken', args: [createArgs, signature] });
});
const token = parseEventLogs({ abi: coreAbi, logs: created.logs, eventName: 'TokenCreated' })[0].args.token;
const info = await read(of.core, coreAbi, 'tokens', [token]);
const [vault, curveModule] = Array.isArray(info) ? [info[10], info[11]] : [info.vault, info.curveModule];
Object.assign(state, { token, vault, tokenCurveModule: curveModule });

const why = (e) => {
  const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
  if (r?.data?.errorName) return `${r.data.errorName}(${(r.data.args ?? []).join(', ')})`;
  return r?.reason ?? r?.signature ?? e.shortMessage ?? e.message;
};
/** eth_call that must be refused; returns the reason the chain gives. */
async function refusal(account, address, abi, functionName, args) {
  try {
    await publicClient.simulateContract({ account, address, abi, functionName, args });
  } catch (e) {
    return why(e);
  }
  throw new Error(`${functionName} was expected to be refused`);
}

// ---- 4. a buy before settlement, mined as a failed transaction ------------------------------------------------------
const earlyArgs = [token, parseUnits('1000', 18), parseUnits('10', 6), 0n, '0x'];
if (!state.tx.earlyBuy) {
  if ((await phase()) >= 2) throw new Error('the sale settled before the early buy; run again with --new-sale');
  const evaluated = await read(curveModule, art.module.abi, 'evaluate', [{
    token, trader: operator.address, amount: earlyArgs[1], isBuy: true,
    remainingForSale: amounts.saleAmount, totalRaised: 0n, timestamp: 0n, proof: '0x',
  }]);
  if (evaluated.executable) throw new Error('the module allows a buy before settlement');
  state.earlyBuy = {
    salePhase: PHASES[await phase()], moduleReason: evaluated.reason,
    ethCallRevert: await refusal(operator, of.core, coreAbi, 'buy', earlyArgs),
  };
}
// A fixed gas limit, so that the node does not refuse to send it and the failure is on chain for anyone to see.
await step('earlyBuy', 'buy before the sale settles (must revert)', () => (
  { account: operator, to: of.core, data: encodeFunctionData({ abi: coreAbi, functionName: 'buy', args: earlyArgs }), gas: 1_500_000n }
), 'reverted');
check('buy before settlement', state.earlyBuy);

// ---- 5. three sealed bids ------------------------------------------------------------------------------------------
const config = await read(sale, art.sale.abi, 'config');
const operatorAbi = parseAbi(['function wrap(address,uint256)', 'function setOperator(address,uint48)']);
for (let n = Number(await read(sale, art.sale.abi, 'bidCount')); n < PLAN.length; n++) {
  if ((await clock()) >= Number(config.closesAt) - 30) break;
  const [name, rung, budget] = PLAN[n];
  const who = bidders[name];
  if (realKeys && (await publicClient.getBalance({ address: who.address })) < (BIDDER_GAS_UNITS * gasPrice) / 2n) {
    await step(`gas:${name}:${sale}`, `gas money for ${name}`, () => ({ account: operator, to: who.address, value: BIDDER_GAS_UNITS * gasPrice }));
  }
  const shield = parseUnits('1000', 6); // the same for every bidder, so shielding says nothing about the bid
  await call(`mint:${name}`, `${name}: mint test USDC`, who, USDC, erc20Abi, 'mint', [who.address, shield]);
  await call(`approve:${name}`, `${name}: approve`, who, USDC, erc20Abi, 'approve', [CUSDC, shield]);
  await call(`wrap:${name}`, `${name}: shield 1000 USDC`, who, CUSDC, operatorAbi, 'wrap', [who.address, shield]);
  await call(`operator:${name}:${sale}`, `${name}: authorise the sale`, who, CUSDC, operatorAbi, 'setOperator', [sale, Number(config.closesAt)]);
  await step(`bid:${name}:${sale}`, `${name}: sealed bid`, async () => {
    // The first encryption downloads Zama's public parameters, a few MB, and a slow link can drop it.
    let enc;
    for (let i = 1; !enc; i++) {
      const fhe = await makeFhe(who);
      try {
        enc = await fhe.encryptBid(sale, who.address, rung, budget * 1_000_000n);
      } catch (e) {
        if (i >= 5) throw e;
        console.log('  encryption failed, trying again:', e.shortMessage ?? e.message);
        await pause(5000);
      } finally {
        fhe.dispose();
      }
    }
    return write({ account: who, address: sale, abi: art.sale.abi, functionName: 'bid', args: [enc.rung, enc.budget, enc.proof] });
  });
}
const bids = Number(await read(sale, art.sale.abi, 'bidCount'));
if (bids !== PLAN.length) throw new Error(`only ${bids} of ${PLAN.length} bids landed before the deadline; run again with --new-sale and a larger --minutes`);

// ---- 6. close, decrypt, finalize -----------------------------------------------------------------------------------
if ((await phase()) === 0) {
  if (onFork) {
    await testClient.setNextBlockTimestamp({ timestamp: BigInt(config.closesAt) + 1n });
    await testClient.mine({ blocks: 1 });
  } else {
    console.log('waiting for the sale to close…');
    while ((await publicClient.getBlock()).timestamp < BigInt(config.closesAt)) await pause(5000);
  }
  await call(`close:${sale}`, 'close', operator, sale, art.sale.abi, 'close');
}
if ((await phase()) === 1) {
  const kmsCode = onFork && (await publicClient.getCode({ address: KMS_VERIFIER }));
  await step(`finalize:${sale}`, 'finalize', async () => {
    let rung, demandAt, demandAbove, proof;
    if (onFork) {
      // Stand-in, fork only: runtime code that answers `true` to every call. Put back right after finalize.
      await testClient.setCode({ address: KMS_VERIFIER, bytecode: '0x600160005260206000f3' });
      ({ rung, demandAt, demandAbove } = CERTIFICATE);
      proof = '0x';
      state.settlement = 'SIMULATED on the fork: KMSVerifier replaced by a stub, certificate typed in by the script';
    } else {
      const handles = await read(sale, art.sale.abi, 'certificateHandles');
      const fhe = await makeFhe(operator);
      const deadline = Date.now() + waitMinutes * 60_000;
      let cert;
      while (!cert) {
        try {
          cert = await fhe.decryptPublic([...handles]);
        } catch (e) {
          if (Date.now() > deadline) {
            console.log(`Zama has not decrypted the certificate after ${waitMinutes} minutes. Run the script again later.`);
            process.exit(2);
          }
          console.log('  not ready yet:', e.shortMessage ?? e.message?.slice(0, 120));
          await pause(15_000);
        }
      }
      fhe.dispose();
      [rung, demandAt, demandAbove] = cert.values;
      proof = cert.proof;
      state.settlement = 'Zama testnet KMS signatures, verified on chain by the sale';
    }
    return write({
      account: operator, address: sale, abi: art.sale.abi, functionName: 'finalize', args: [Number(rung), demandAt, demandAbove, proof],
    });
  });
  if (onFork) await testClient.setCode({ address: KMS_VERIFIER, bytecode: kmsCode });
}
if ((await phase()) !== 2) throw new Error(`the sale is ${PHASES[await phase()]}, not Settled`);
const certificate = await read(sale, art.sale.abi, 'certificate');
const price = await read(curveModule, art.module.abi, 'price');
check('settlement', {
  how: state.settlement, certifiedUsdcPerMillionTokens: formatUnits(certificate.price, 6),
  modulePriceUsdcPerToken: formatUnits(price, 6),
});

// ---- 7. the public round, through our Core --------------------------------------------------------------------------
const balance = (address) => read(address, art.token.abi, 'balanceOf', [operator.address]);
const first = parseUnits('10000000', 18);
await call('buyFirst', 'buy 10M tokens at the certified price', operator, of.core, coreAbi, 'buy', [token, first, parseUnits('1000', 6), 0n, '0x']);
if (!state.tx.buyRest) {
  check('after the first buy', {
    received: formatUnits(await balance(token), 18), toVaultUsdc: formatUnits(await read(vault, vaultAbi, 'totalRaised'), 6),
    sellBack: `refused: ${await refusal(operator, of.core, coreAbi, 'sell', [token, parseUnits('1000', 18), 0n, 0n, '0x'])}`,
  });
}
const last = await step('buyRest', 'buy out the public round', async () => write({ // migration runs inside this buy
  account: operator, address: of.core, abi: coreAbi, functionName: 'buy',
  args: [token, await read(vault, vaultAbi, 'remainingForSale'), parseUnits('5000', 6), 0n, '0x'],
}));
const PHASE = ['Created', 'Trading', 'MigratePending', 'Migrated', 'Terminal', 'SoldOut'];
if (PHASE[await read(vault, vaultAbi, 'phase')] !== 'Migrated') {
  await call('migrate', 'migrate', operator, of.core, coreAbi, 'migrate', [token]);
}
// The pool is the address that received both the token and USDC from the vault.
const receipt = state.tx.migrate ? await publicClient.getTransactionReceipt({ hash: state.tx.migrate.hash }) : last;
const moved = (address) => parseEventLogs({ abi: art.token.abi, logs: receipt.logs, eventName: 'Transfer' })
  .filter((l) => l.address.toLowerCase() === address.toLowerCase() && l.args.from.toLowerCase() === vault.toLowerCase());
const toPool = moved(token).find((t) => moved(USDC).some((q) => q.args.to === t.args.to));
if (!toPool) throw new Error('no liquidity transfer found in the migration receipt');
// Read just after migration, before anyone else can trade, when the node still has that block.
const reserve = async (address) => {
  const args = { address, abi: art.token.abi, functionName: 'balanceOf', args: [toPool.args.to] };
  try {
    return await publicClient.readContract({ ...args, blockNumber: receipt.blockNumber });
  } catch {
    return publicClient.readContract(args);
  }
};
const [tokens, dollars] = [await reserve(token), await reserve(USDC)];
const opening = (dollars * 10n ** 18n) / tokens;
check('after migration', {
  vaultPhase: PHASE[await read(vault, vaultAbi, 'phase')], pool: toPool.args.to,
  poolTokens: formatUnits(tokens, 18), poolUsdc: formatUnits(dollars, 6),
  openingPriceUsdcPerToken: formatUnits(opening, 6), certifiedPriceUsdcPerToken: formatUnits(price, 6),
  openingEqualsCertified: dollars * 10n ** 18n === price * tokens,
});
if (dollars * 10n ** 18n !== price * tokens) process.exitCode = 1;

const sum = (txs) => txs.reduce((n, t) => n + (t.gas ?? 0), 0);
const total = of.deployGas + sum(Object.values(state.tx)) + sum(state.failed ?? [])
  + sum((state.abandonedSales ?? []).flatMap((s) => Object.values(s.tx)));
state.gas = {
  openfourCopy: of.deployGas, total, atGwei: 0.1, costAtThatPrice: `${formatEther(BigInt(total) * 100_000_000n)} tBNB`,
};
state.finishedAt ??= new Date().toISOString();
save();
console.log(`total gas ${total}, ${state.gas.costAtThatPrice} at 0.1 gwei. Written to ${file.slice(root.length)}`);
if (!onFork) {
  console.log('\nFor the docs:\n\n| Step | Transaction |\n| --- | --- |');
  for (const key of ['registerPreset', 'openSale', 'createToken', 'earlyBuy', `close:${sale}`, `finalize:${sale}`, 'buyFirst', 'buyRest', 'migrate']) {
    const t = state.tx[key];
    if (t) console.log(`| ${t.label} (${t.status}) | [${t.hash.slice(0, 10)}…](${t.url}) |`);
  }
}
process.exit();
