// The data behind the web app's "Walk through a real sale" page (web/src/replay.json), rebuilt from the evidence file
// and the chain. Reads only: no key, no transaction.
//   node scripts/replay-data.mjs           checks the committed file against BSC testnet
//   node scripts/replay-data.mjs --write   writes it again
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, decodeFunctionData, http } from 'viem';
import { bscTestnet } from 'viem/chains';
import { saleAbi } from '../web/src/lib/abi.ts';

const SALE = '0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E';
const file = new URL('../web/src/replay.json', import.meta.url);
const evidence = JSON.parse(readFileSync(new URL(`../docs/evidence/${SALE}.json`, import.meta.url), 'utf8'));
// Limit prices of the four test bids, as written in scripts/scenario.mjs (an index into the ladder).
const rungs = { ada: 7, ben: 4, cleo: 3, dov: 1 };

const client = createPublicClient({
  chain: bscTestnet, transport: http(process.env.RPC_URL ?? 'https://bsc-testnet.publicnode.com'),
});
const at = { address: SALE, abi: saleAbi };
const read = (functionName, args) => client.readContract({ ...at, functionName, args });

async function step(label) {
  const found = evidence.steps.find((s) => s.label === label);
  assert.ok(found, `no step "${label}" in the evidence file`);
  const hash = found.tx.split('/tx/')[1];
  const [receipt, tx] = await Promise.all([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })]);
  assert.equal(receipt.status, 'success', `${label} failed on chain`);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  return { tx: hash, time: Number(block.timestamp), to: receipt.to.toLowerCase(), from: receipt.from, input: tx.input };
}

/** A step sent to the sale itself, decoded, so a wrong hash cannot pass as the right call. */
async function call(label, functionName) {
  const { to, input, ...rest } = await step(label);
  assert.equal(to, SALE.toLowerCase(), `${label} did not go to the sale`);
  const decoded = decodeFunctionData({ abi: saleAbi, data: input });
  assert.equal(decoded.functionName, functionName, label);
  return { ...rest, args: decoded.args ?? [] };
}
const link = ({ tx, time }) => ({ tx, time });

const [phase, bidCount, ladder, config, certificate] = await Promise.all(
  ['phase', 'bidCount', 'ladder', 'config', 'certificate'].map((f) => read(f)),
);
assert.equal(phase, 2, 'the sale is not settled');
const names = Object.keys(rungs);
assert.equal(Number(bidCount), names.length);

const issuer = (await step('open sale')).from;
const bids = [];
for (const [i, name] of names.entries()) {
  const sealed = await call(`${name}: sealed bid`, 'bid');
  const claim = await call(`${name}: claim`, 'claim');
  assert.equal(claim.args[0], BigInt(i), `${name}: claim is for another bid`);
  const stored = await read('getBid', [BigInt(i)]);
  assert.ok(stored.claimed);
  // The page says who sent what.
  assert.equal(sealed.from.toLowerCase(), stored.bidder.toLowerCase(), `${name}: bid sent by another account`);
  assert.equal(claim.from, issuer, `${name}: claim not sent by the issuer`);
  bids.push({
    name,
    bidder: stored.bidder,
    shield: (await step(`${name}: shield 1000`)).tx,
    sealed: { ...link(sealed), rung: sealed.args[0], budget: sealed.args[1] },
    claim: { ...link(claim), spend: stored.spend, tokens: stored.tokens },
    published: { rung: rungs[name], ...evidence.results[name] },
  });
}
const finalize = await call('finalize', 'finalize');
assert.deepEqual(finalize.args.slice(0, 3).map(Number), [certificate.rung, Number(certificate.demandAt), Number(certificate.demandAbove)]);

const data = {
  sale: SALE,
  token: evidence.token,
  lots: String(config.lots),
  lotUnits: String(config.lotUnits),
  ladder: ladder.map(String),
  closesAt: config.closesAt,
  open: link(await step('open sale')),
  bids,
  close: link(await call('close', 'close')),
  finalize: link(finalize),
  certificate: {
    rung: certificate.rung,
    demandAt: String(certificate.demandAt),
    demandAbove: String(certificate.demandAbove),
    price: String(certificate.price),
    raised: String(certificate.raised),
  },
};
const text = `${JSON.stringify(data, null, 2)}\n`;
if (process.argv.includes('--write')) {
  writeFileSync(file, text);
  console.log('wrote web/src/replay.json');
} else {
  assert.equal(readFileSync(file, 'utf8'), text, 'web/src/replay.json does not match the chain');
  console.log('web/src/replay.json matches BSC testnet');
}
