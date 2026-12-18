// Runs a whole sale with four bidders: open, shield, seal, close, certify, claim, decrypt.
//   node scripts/scenario.mjs [--minutes 12] [--open-only] [--name Murmur]
// Writes every transaction to docs/evidence/.
import { mkdirSync, writeFileSync } from 'node:fs';
import { formatUnits, parseAbi, parseEther, parseEventLogs } from 'viem';
import {
  accounts, artifact, chain, deployments, erc20Abi, isLocal, link, makeFhe, publicClient, send, testClient, walletFor,
} from './lib.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const minutes = Number(arg('minutes', 12));
const tokenName = arg('name', 'Murmur');
const openOnly = process.argv.includes('--open-only');
const d = deployments()[chain.id];
const { deployer, ...bidders } = accounts();
const factoryAbi = artifact('SottoFactory').abi;
const saleAbi = artifact('SottoSale').abi;
const cAbi = parseAbi(['function wrap(address,uint256)', 'function setOperator(address,uint48)']);
const usdc = (n) => BigInt(Math.round(n * 1e6));
const show = (n) => formatUnits(n, 6);

const evidence = { chain: chain.id, factory: d.factory, sale: '', steps: [] };
const note = (label, receipt) => {
  evidence.steps.push({ label, tx: link(receipt.transactionHash), gas: Number(receipt.gasUsed) });
  console.log(label.padEnd(26), `gas ${String(receipt.gasUsed).padStart(8)}`, link(receipt.transactionHash));
  return receipt;
};

// 200 lots of 1M tokens, eight rungs from 0.50 to 4.00 USDC per lot.
const ladder = Array.from({ length: 8 }, (_, i) => usdc((i + 1) / 2));
const now = Number((await publicClient.getBlock()).timestamp);
const launched = note('open sale', await send(deployer, {
  address: d.factory, abi: factoryAbi, functionName: 'launch',
  args: [tokenName, tokenName.toUpperCase(), 1_000_000_000n, {
    lots: 200n, tokensPerLot: 1_000_000n, minRaise: usdc(100), opensAt: 0, closesAt: now + minutes * 60, ladder,
    metadata: 'A fixed-supply test token. 20% is sold here at one price set by sealed bids.',
  }],
}));
const [created] = parseEventLogs({ abi: factoryAbi, logs: launched.logs, eventName: 'SaleCreated' });
const sale = { address: created.args.sale, abi: saleAbi };
evidence.sale = sale.address;
evidence.token = created.args.token;
evidence.confidentialToken = created.args.confidentialToken;
console.log('sale', sale.address);

// Target at 2.00 (rung 3) is 400. Demand there is 450, above it 250: rung 3 clears and shares 150 of 200.
const plan = [
  ['ada', 7, 150],
  ['ben', 4, 100],
  ['cleo', 3, 200],
  ['dov', 1, 175.5],
];
for (const [name, rung, budget] of plan) {
  const who = bidders[name];
  const gasMoney = parseEther('0.0006');
  if (!isLocal && (await publicClient.getBalance({ address: who.address })) < gasMoney) {
    const hash = await walletFor(deployer).sendTransaction({ to: who.address, value: gasMoney });
    await publicClient.waitForTransactionReceipt({ hash });
  }
  // Everyone shields the same round amount, so the public shield says nothing about the bid.
  const shield = usdc(1000);
  await send(who, { address: d.usdc, abi: erc20Abi, functionName: 'mint', args: [who.address, shield] });
  await send(who, { address: d.usdc, abi: erc20Abi, functionName: 'approve', args: [d.cusdc, shield] });
  note(`${name}: shield 1000`, await send(who, { address: d.cusdc, abi: cAbi, functionName: 'wrap', args: [who.address, shield] }));
  note(`${name}: authorise sale`, await send(who, { address: d.cusdc, abi: cAbi, functionName: 'setOperator', args: [sale.address, now + minutes * 60] }));
  const fhe = await makeFhe(who);
  const enc = await fhe.encryptBid(sale.address, who.address, rung, usdc(budget));
  note(`${name}: sealed bid`, await send(who, { ...sale, functionName: 'bid', args: [enc.rung, enc.budget, enc.proof] }));
  fhe.dispose();
}

if (!openOnly) {
  if (isLocal) {
    await testClient.increaseTime({ seconds: minutes * 60 });
    await testClient.mine({ blocks: 1 });
  } else {
    console.log('waiting for the sale to close…');
    while (Number((await publicClient.getBlock()).timestamp) < now + minutes * 60) await new Promise((r) => setTimeout(r, 5000));
  }
  note('close', await send(deployer, { ...sale, functionName: 'close' }));

  const fhe = await makeFhe(deployer);
  const handles = await publicClient.readContract({ ...sale, functionName: 'certificateHandles' });
  const started = Date.now();
  const cert = await retry(() => fhe.decryptPublic([...handles]));
  evidence.publicDecryptMs = Date.now() - started;
  const [rung, at, above] = cert.values;
  console.log(`certificate: rung ${rung}, demand at ${show(at)}, above ${show(above)} (${evidence.publicDecryptMs} ms)`);
  note('finalize', await send(deployer, { ...sale, functionName: 'finalize', args: [Number(rung), at, above, cert.proof] }));
  evidence.certificate = { rung: Number(rung), demandAt: show(at), demandAbove: show(above), price: show(ladder[Number(rung)]) };

  evidence.results = {};
  for (const [i, [name]] of plan.entries()) {
    note(`${name}: claim`, await send(deployer, { ...sale, functionName: 'claim', args: [BigInt(i)] }));
    const mine = await makeFhe(bidders[name]);
    const b = await publicClient.readContract({ ...sale, functionName: 'getBid', args: [BigInt(i)] });
    const clear = await retry(() => mine.decryptMine(
      [b.budget, b.spend, b.tokens].map((handle) => ({ handle, contract: sale.address }))));
    evidence.results[name] = { budget: show(clear[b.budget]), spend: show(clear[b.spend]), tokens: show(clear[b.tokens]) };
    console.log('  ', name, evidence.results[name]);
    mine.dispose();
  }
  note('sweep dust', await send(deployer, { ...sale, functionName: 'sweepDust' }));
}

const dir = new URL('../docs/evidence/', import.meta.url);
mkdirSync(dir, { recursive: true });
if (!isLocal) writeFileSync(new URL(`${sale.address}.json`, dir), `${JSON.stringify(evidence, null, 2)}\n`);
console.log('gas total', evidence.steps.reduce((s, x) => s + x.gas, 0));
process.exit(0);

/** The coprocessor needs a moment after a transaction before its results can be decrypted. */
async function retry(fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= 20) throw e;
      console.log('  not ready yet:', e.shortMessage ?? e.message?.slice(0, 120));
      await new Promise((r) => setTimeout(r, isLocal ? 200 : 6000));
    }
  }
}
