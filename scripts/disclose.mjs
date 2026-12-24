// Selective disclosure on a settled sale: one bidder lets one auditor read one bid, and nobody else gets in.
//   node scripts/disclose.mjs [--sale 0x…] [--bid 0] [--as ada]
// The auditor and the stranger are fresh accounts without gas: reading needs a signature, not a transaction. On testnet the
// auditor's key and the grant are kept in .secrets/auditor.json (git-ignored), because Zama can take hours to see a new
// grant: run the same command again and it goes on with that grant instead of making another permanent one.
// Writes docs/evidence/disclosure.json and names the auditor in web/src/disclosures.json.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { accounts, artifact, chain, freshAccount, isLocal, link, makeFhe, publicClient, send } from './lib.mjs';
import { reach } from '../web/src/lib/access.ts';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const file = (path) => new URL(`../${path}`, import.meta.url);
const json = (path) => JSON.parse(readFileSync(file(path), 'utf8'));
const ACL = isLocal ? '0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D' : '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36';
const sale = { address: getAddress(arg('sale', json('web/src/replay.json').sale)), abi: artifact('SottoSale').abi };
const id = BigInt(arg('bid', '0'));
const bidder = accounts()[arg('as', 'ada')];
const stateFile = file('.secrets/auditor.json');
const saved = !isLocal && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : undefined;
const state = saved?.sale === sale.address && saved.bid === Number(id)
  ? saved
  : { sale: sale.address, bid: Number(id), key: generatePrivateKey() };
const save = () => {
  if (isLocal) return;
  mkdirSync(file('.secrets/'), { recursive: true, mode: 0o700 });
  writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
};
const auditor = privateKeyToAccount(state.key);
const stranger = freshAccount();

const read = (functionName, args) => publicClient.readContract({ ...sale, functionName, args });
const [bid, config] = await Promise.all([read('getBid', [id]), read('config')]);
assert.equal(bid.bidder.toLowerCase(), bidder.address.toLowerCase(), 'that bid belongs to somebody else');
assert.ok(bid.claimed, 'claim the bid first, so that the grant covers the result too');
const names = ['rung', 'budget', 'spend', 'tokens'];
const access = async () => Object.fromEntries(await Promise.all(
  Object.entries({ bidder: bidder.address, issuer: config.issuer, auditor: auditor.address, stranger: stranger.address, public: 'public' })
    .map(async ([role, who]) => [role, await reach(publicClient, ACL, bid, who)])));

const items = names.map((n) => ({ handle: bid[n], contract: sale.address }));
const decrypt = async (account) => {
  const fhe = await makeFhe(account);
  try {
    const clear = await fhe.decryptMine(items);
    return Object.fromEntries(names.map((n) => [n, String(clear[bid[n]])]));
  } finally {
    fhe.dispose();
  }
};
const retry = async (fn, tries = isLocal ? 3 : 40) => {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      console.log('  not ready yet:', (e.shortMessage ?? e.message ?? '').slice(0, 120));
      await new Promise((r) => setTimeout(r, isLocal ? 200 : 15_000));
    }
  }
};
// First, because a grant is permanent: if the bidder cannot decrypt now, Zama is not answering and nothing is sent.
const own = await retry(() => decrypt(bidder));

const closed = { bidder: 'all', issuer: 'none', auditor: 'none', stranger: 'none', public: 'none' };
if (!state.grant) {
  assert.deepEqual(await access(), closed, 'somebody was let in before this run');
  save();
  const receipt = await send(bidder, { ...sale, functionName: 'grantView', args: [id, auditor.address] });
  Object.assign(state, { grant: link(receipt.transactionHash), gas: Number(receipt.gasUsed) });
  save();
}
console.log('grantView', state.grant, `gas ${state.gas}`);
const after = await access();
assert.deepEqual(after, { ...closed, auditor: 'all' });

const audited = await retry(() => decrypt(auditor));
assert.deepEqual(audited, own, 'the auditor read something else than the bidder');
// Only the access check itself counts as a refusal. A timeout or a network error stops the script instead.
const refusal = await retry(() => decrypt(stranger).then(
  () => assert.fail('a stranger could decrypt the bid'),
  (e) => {
    for (let c = e; c; c = c.cause) if (/is not authorized to decrypt/.test(c.message)) return c.message.split('\n')[0];
    throw e;
  },
), 3);
console.log('auditor read', audited, '\nstranger refused:', refusal);

if (!isLocal) {
  writeFileSync(file('docs/evidence/disclosure.json'), `${JSON.stringify({
    chain: chain.id, sale: sale.address, bid: Number(id), grant: state.grant, gas: state.gas,
    bidder: bidder.address, issuer: config.issuer, auditor: auditor.address, stranger: stranger.address,
    before: closed, after, auditorRead: audited, strangerRefused: refusal,
  }, null, 2)}\n`);
  writeFileSync(file('web/src/disclosures.json'), `${JSON.stringify({ ...json('web/src/disclosures.json'), [sale.address]: { auditor: auditor.address, bid: Number(id), grant: state.grant } }, null, 2)}\n`);
}
process.exit(0);
