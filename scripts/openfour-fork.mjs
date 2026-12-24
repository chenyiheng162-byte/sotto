// Runs SottoCurveModule against the real OpenFour Core on a local fork of BSC testnet.
//
//   npm run compile && npm run openfour:fork
//
// Nothing is sent to a public network. The script starts `hardhat node` as a fork, uses OpenFour's own fork tool
// (four-meme-community/openfour-docs, pinned below) to create a private proxy set around the implementations already on
// testnet, registers the deployed SottoCurveModule in it, and launches through that Core. The deployer key is random,
// lives only in this process and holds funds only on the fork.
//
// The fork is pinned one block before a real testnet sale was finalized. So the sale starts unsettled, and is then
// settled on the fork by replaying its real finalize() call, KMS signatures included. Nothing is mocked.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createTestClient, createWalletClient, defineChain,
  encodeAbiParameters, encodePacked, formatUnits, http, keccak256, parseAbi, parseEventLogs, parseUnits, toHex,
  zeroAddress, zeroHash,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const DOCS_REPO = 'https://github.com/four-meme-community/openfour-docs.git';
const DOCS_COMMIT = '079a45e';
const FORK_URL = process.env.FORK_URL ?? 'https://bsc-testnet.publicnode.com';
// The full sale in the README and the transaction that settled it on testnet. The fork starts one block earlier.
const SALE = '0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E';
const FINALIZE_TX = '0x071d4faeaa2a24ecdd5cf3d8ace20f719607d467e5c606751f4af0c42df0ce43';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = `${root}cache/openfour-docs`;
const sotto = JSON.parse(readFileSync(`${root}web/src/deployments.json`))['97'];
const artifact = (path) => JSON.parse(readFileSync(`${root}artifacts/contracts/${path}.json`));

if (!existsSync(`${docs}/.git`)) execFileSync('git', ['clone', '-q', DOCS_REPO, docs], { stdio: 'inherit' });
execFileSync('git', ['-C', docs, 'checkout', '-q', DOCS_COMMIT], { stdio: 'inherit' });
const forkTool = `${docs}/developer/fork-deploy`;
if (!existsSync(`${forkTool}/node_modules`)) {
  execFileSync('npm', ['ci', '--workspaces=false', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: forkTool, stdio: 'inherit' });
}

const remote = createPublicClient({ transport: http(FORK_URL) });
const finalize = await remote.getTransaction({ hash: FINALIZE_TX });
const forkBlock = finalize.blockNumber - 1n;

const port = await new Promise((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => done(port));
  });
});
const rpc = `http://127.0.0.1:${port}`;
const node = spawn(`${root}node_modules/.bin/hardhat`,
  ['node', '--fork', FORK_URL, '--fork-block-number', String(forkBlock), '--chain-id', '97', '--port', String(port)], { cwd: root, stdio: 'ignore' });
process.on('exit', () => node.kill());
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

const chain = defineChain({
  id: 97, name: 'BSC testnet fork', nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const transport = http(rpc, { timeout: 120_000 });
const client = createPublicClient({ chain, transport, pollingInterval: 100 });
const forkKey = generatePrivateKey();
const account = privateKeyToAccount(forkKey);
const wallet = createWalletClient({ account, chain, transport });
const testClient = createTestClient({ chain, transport, mode: 'hardhat' });

for (let i = 0; ; i++) {
  try {
    await client.getChainId();
    break;
  } catch (e) {
    if (i > 100 || node.exitCode !== null) throw new Error('The fork node did not start', { cause: e });
    await new Promise((r) => setTimeout(r, 300));
  }
}
await testClient.setBalance({ address: account.address, value: parseUnits('10', 18) });

const steps = [];
const report = {
  note: 'Local fork of BSC testnet. None of these transactions exist on a public chain.',
  openfourDocs: `${DOCS_REPO.replace('.git', '')}/tree/${DOCS_COMMIT}`,
  forkBlock: Number(forkBlock), ranAt: new Date().toISOString(), steps,
};
function record(step, result, detail = {}) {
  steps.push({ step, result, ...detail });
  console.log(`${result.padEnd(8)} ${step}${Object.keys(detail).length ? `  ${JSON.stringify(detail)}` : ''}`);
}
function save() {
  mkdirSync(`${root}docs/evidence`, { recursive: true });
  writeFileSync(`${root}docs/evidence/openfour-fork.json`, `${JSON.stringify(report, null, 2)}\n`);
}

// OpenFour's fork tool, unchanged. It only ever sees the local node and the throwaway key.
// It sends transactions back to back and ethers caches the nonce for 250 ms, so a transaction mined sooner than that
// makes the next one reuse its nonce. Mine each one only after it has waited 400 ms.
await testClient.setAutomine(false);
// The Stock4 sandbox is left out of the address list (a supported option): this launch does not use it.
const addressList = JSON.parse(readFileSync(`${forkTool}/source/bsctestnet.json`));
delete addressList.stock4Sih;
writeFileSync(`${root}cache/openfour-source.json`, JSON.stringify(addressList));
const tool = spawn(process.execPath, ['fork-from-chain.js'], {
  cwd: forkTool,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, RPC_URL: rpc, DEPLOYER_PRIVATE_KEY: forkKey,
    SOURCE_DEPLOYMENT: `${root}cache/openfour-source.json` },
  stdio: 'inherit',
});
let toolExit;
tool.on('error', () => { toolExit = -1; });
tool.on('exit', (code) => { toolExit = code ?? -1; });
while (toolExit === undefined) {
  const { transactions } = await client.getBlock({ blockTag: 'pending' });
  if (transactions.length) {
    await new Promise((r) => setTimeout(r, 400));
    await testClient.mine({ blocks: 1 });
  }
  await new Promise((r) => setTimeout(r, 100));
}
if (toolExit !== 0) throw new Error(`OpenFour's fork tool failed (exit ${toolExit})`);
await testClient.setAutomine(true);
const fork = JSON.parse(readFileSync(`${forkTool}/out/fork-deployment.json`));
const of = fork.addresses;
record('OpenFour fork tool: private proxy set on the fork', 'ok', { core: of.core, registry: of.registry });

const docsAbi = (name) => {
  const json = JSON.parse(readFileSync(`${docs}/scripts/abi/${name}.json`));
  return Array.isArray(json) ? json : json.abi;
};
const errors = docsAbi('IOpenFourErrors').filter((x) => x.type === 'error');
const withErrors = (abi) => [...abi.filter((x) => x.type !== 'error'), ...errors];
const registryAbi = withErrors(docsAbi('OpenFourRegistry'));
const coreAbi = withErrors(docsAbi('OpenFourCore'));
const toolsAbi = withErrors(docsAbi('OpenFourTools'));
const moduleAbi = artifact('openfour/SottoCurveModule.sol/SottoCurveModule').abi;
const saleAbi = artifact('SottoSale.sol/SottoSale').abi;
const factoryAbi = artifact('SottoFactory.sol/SottoFactory').abi;
const tokenAbi = artifact('LaunchToken.sol/LaunchToken').abi;
const vaultAbi = parseAbi([
  'function remainingForSale() view returns (uint256)',
  'function totalRaised() view returns (uint256)',
  'function phase() view returns (uint8)',
  'function isSoldOut() view returns (bool)',
]);

const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args });
async function send(address, abi, functionName, args = []) {
  const { request } = await client.simulateContract({ account, address, abi, functionName, args });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${functionName} reverted`);
  return receipt;
}
const why = (e) => {
  const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
  if (r?.data?.errorName) return `${r.data.errorName}(${(r.data.args ?? []).join(', ')})`;
  return r?.reason ?? r?.signature ?? e.shortMessage ?? e.message;
};
/** A call that must be refused. Records the reason the chain gives. */
async function refused(step, address, abi, functionName, args, detail = {}) {
  try {
    await client.simulateContract({ account, address, abi, functionName, args });
  } catch (e) {
    return record(step, 'refused', { reason: why(e), ...detail });
  }
  record(step, 'UNEXPECTED', detail);
  process.exitCode = 1;
}

// 1. Register the module already deployed on testnet, then a preset that is Bonding V1 with only the curve replaced.
const moduleKey = keccak256(toHex('module.curve.sotto_clearing'));
await send(of.registry, registryAbi, 'upsertModule', [moduleKey, sotto.curveModule, 2, {
  moduleId: moduleKey, version: '1.0.0', name: 'SottoCurveModule', description: 'Curve priced by a sealed Sotto round',
  author: account.address, feeShareBps: 0,
}, true]);
const bondingId = BigInt(fork.presets.bondingV1);
const bonding = await read(of.registry, registryAbi, 'getPreset', [bondingId]);
const presetId = 20270115001n;
async function deploy(path, args) {
  const { abi, bytecode } = artifact(path);
  const hash = await wallet.deployContract({ abi, bytecode, args });
  return (await client.waitForTransactionReceipt({ hash })).contractAddress;
}
const validatorPath = 'openfour/SottoPresetValidator.sol/SottoPresetValidator';
const validator = await deploy(validatorPath, [sotto.factory]);
await send(of.registry, registryAbi, 'upsertPreset', [
  { ...bonding, id: presetId, name: 'Sotto sealed round', curveModuleId: moduleKey, validator, author: account.address },
]);
record('Register SottoCurveModule and a preset on the forked Registry', 'ok', {
  curveModuleImplementation: sotto.curveModule, presetId: String(presetId), validator: 'SottoPresetValidator',
});

// The quote asset is a fresh 18-decimal test dollar, standing in for the currency of the sealed round.
const supplyOfQuote = parseUnits('1000000', 18);
const quote = await deploy('LaunchToken.sol/LaunchToken', ['Fork test dollar', 'FUSD', supplyOfQuote, account.address]);
await send(quote, tokenAbi, 'approve', [of.core, supplyOfQuote]);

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

// 100M tokens for sale. The sale's top rung is 4 per 1M tokens, so that is the raise to declare before it settles.
// Supply beyond the sale goes into the pool at migration, along with the raise less a 2% fee. With 98M tokens there,
// the pool opens at the certified price whatever that turns out to be. A smaller reserve opens it higher.
const amounts = { maxSupply: parseUnits('198000000', 18), saleAmount: parseUnits('100000000', 18) };
let requestId = 0n;
async function createToken(sale, symbol) {
  const raiseAmount = await read(validator, artifact(validatorPath).abi, 'raiseFor', [sale, amounts.saleAmount, 18, 0]);
  const form = { sale, quoteDecimals: '18', premiumBps: '0' };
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
      ++requestId, presetId, (await client.getBlock()).timestamp + 3600n, 0n, 0n, false, zeroAddress,
      [
        symbol, symbol, '', amounts.maxSupply, amounts.saleAmount, raiseAmount, quote, zeroHash,
        ...[token, vault, curve, trade, migrate, custom].map((s) => encodeParams(s, form)),
      ],
    ]],
  );
  const digest = keccak256(encodePacked(['string', 'uint256', 'address', 'bytes32'],
    ['createOpenFourToken', 97n, account.address, keccak256(createArgs)]));
  const signature = await account.signMessage({ message: { raw: digest } });
  const receipt = await send(of.core, coreAbi, 'createToken', [createArgs, signature]);
  const [log] = parseEventLogs({ abi: coreAbi, logs: receipt.logs, eventName: 'TokenCreated' });
  const info = await read(of.core, coreAbi, 'tokens', [log.args.token]);
  const [vaultAddress, curveModule] = Array.isArray(info) ? [info[10], info[11]] : [info.vault, info.curveModule];
  return { token: log.args.token, vault: vaultAddress, curveModule, raiseAmount };
}

// 2. While the sale is unsettled, the token can be created but the public round cannot trade.
const phaseOfSale = async () => ['Bidding', 'Clearing', 'Settled', 'Failed'][await read(SALE, saleAbi, 'phase')];
const open = await createToken(SALE, 'OPEN');
const { vault, curveModule } = open;
record('Create a token through Core while the sale is unsettled', 'ok', {
  salePhase: await phaseOfSale(), token: open.token, declaredRaise: formatUnits(open.raiseAmount, 18),
});
await refused('Buy before the sealed round settles', of.core, coreAbi, 'buy',
  [open.token, parseUnits('1000', 18), parseUnits('10', 18), 0n, '0x']);
const answer = await read(curveModule, moduleAbi, 'evaluate', [{
  token: open.token, trader: account.address, amount: parseUnits('1000', 18), isBuy: true,
  remainingForSale: amounts.saleAmount, totalRaised: 0n, timestamp: 0n, proof: '0x',
}]);
record("The module's answer to Core at that moment", answer.executable ? 'UNEXPECTED' : 'ok', { reason: answer.reason });

// 3. Replay the sale's real settlement. The same token's public round opens at the certified price.
const settled = await wallet.sendTransaction({ to: SALE, data: finalize.input });
const replay = await client.waitForTransactionReceipt({ hash: settled });
if (replay.status !== 'success') throw new Error('finalize() replay reverted');
const certificate = await read(SALE, saleAbi, 'certificate');
record('Settle the sale by replaying its testnet finalize() call', 'ok', {
  salePhase: await phaseOfSale(), originalTx: FINALIZE_TX,
  certifiedPricePerLot: formatUnits(certificate.price, 6),
  modulePricePerToken: formatUnits(await read(curveModule, moduleAbi, 'price'), 18),
});

const balance = () => read(open.token, tokenAbi, 'balanceOf', [account.address]);
record('Who holds the new token before anyone buys', 'ok', {
  vault: formatUnits(await read(open.token, tokenAbi, 'balanceOf', [vault]), 18),
  creator: formatUnits(await balance(), 18),
});

const first = parseUnits('10000000', 18);
const paidBefore = await read(quote, tokenAbi, 'balanceOf', [account.address]);
await send(of.core, coreAbi, 'buy', [open.token, first, parseUnits('1000', 18), 0n, '0x']);
const paid = paidBefore - (await read(quote, tokenAbi, 'balanceOf', [account.address]));
record('Buy 10M tokens at the certified price', (await balance()) === first ? 'ok' : 'UNEXPECTED', {
  received: formatUnits(await balance(), 18), paidIncludingFees: formatUnits(paid, 18),
  toVault: formatUnits(await read(vault, vaultAbi, 'totalRaised'), 18),
});

await send(open.token, tokenAbi, 'approve', [of.core, first]);
await refused('Sell back to the curve', of.core, coreAbi, 'sell', [open.token, parseUnits('1000', 18), 0n, 0n, '0x']);

// 4. Can the same token be sold in a sealed round? Try it with the tokens just bought.
await send(open.token, tokenAbi, 'approve', [sotto.factory, first]);
try {
  await send(sotto.factory, factoryAbi, 'sellExisting', [open.token, {
    lots: 5n, tokensPerLot: 1_000_000n, minRaise: 0n, opensAt: 0,
    closesAt: Number((await client.getBlock()).timestamp) + 86_400, ladder: [1_000_000n, 2_000_000n], metadata: 'fork',
  }]);
  record('Open a second sealed sale of OpenFour-issued tokens already bought (sellExisting)', 'ok');
} catch (e) {
  record('Open a second sealed sale of OpenFour-issued tokens already bought (sellExisting)', 'refused', { reason: why(e) });
}

// 5. Buy out the rest and see whether OpenFour's standard migration accepts this curve.
let lastBuy = [];
try {
  const last = await send(of.core, coreAbi, 'buy',
    [open.token, await read(vault, vaultAbi, 'remainingForSale'), parseUnits('10000', 18), 0n, '0x']);
  lastBuy = last.logs;
  record('Buy out the public round', 'ok', {
    soldOut: await read(vault, vaultAbi, 'isSoldOut'), totalRaised: formatUnits(await read(vault, vaultAbi, 'totalRaised'), 18),
  });
} catch (e) {
  record('Buy out the public round', 'failed', { reason: why(e) });
}
const PHASE = ['Created', 'Trading', 'MigratePending', 'Migrated', 'Terminal', 'SoldOut'];
let phase = await read(vault, vaultAbi, 'phase');
if (PHASE[phase] !== 'Migrated') {
  try {
    await send(of.core, coreAbi, 'migrate', [open.token]);
  } catch (e) {
    record('Migrate', 'failed', { reason: why(e) });
  }
  phase = await read(vault, vaultAbi, 'phase');
}
// What migration put into the PancakeSwap pool: the address that received both the token and the quote from the vault.
const moved = (token) => parseEventLogs({ abi: tokenAbi, logs: lastBuy, eventName: 'Transfer' })
  .filter((l) => l.address.toLowerCase() === token.toLowerCase() && l.args.from.toLowerCase() === vault.toLowerCase());
const toPool = moved(open.token).find((t) => moved(quote).some((q) => q.args.to === t.args.to));
if (toPool) {
  const reserve = (token) => read(token, tokenAbi, 'balanceOf', [toPool.args.to]);
  const [tokens, dollars] = [await reserve(open.token), await reserve(quote)];
  record('Liquidity in the pool after migration', 'ok', {
    pool: toPool.args.to, tokens: formatUnits(tokens, 18), quote: formatUnits(dollars, 18),
    openingPricePerToken: formatUnits((dollars * 10n ** 18n) / tokens, 18), certifiedPricePerToken: '0.000002',
  });
}
record('Vault phase at the end', 'ok', {
  phase: PHASE[phase] ?? String(phase),
  declaredRaise: formatUnits(open.raiseAmount, 18), raised: formatUnits(await read(vault, vaultAbi, 'totalRaised'), 18),
});

save();
console.log('\nWritten to docs/evidence/openfour-fork.json');
process.exit();
