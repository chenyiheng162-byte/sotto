// Clicks Settle and Claim in the production build of the web app, on a local fork of BSC testnet taken right after a
// real sale was closed. The public decryption goes to Zama's live testnet relayer from the browser, and the fork's copy
// of Zama's contracts checks the signatures. Accounts are impersonated on the fork: no key, nothing sent to testnet.
// Needs the network, an RPC that still serves the old block, and no COOP/COEP headers (as on GitHub Pages).
//   node scripts/check-web-fork.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { createPublicClient, http } from 'viem';
import { bscTestnet } from 'viem/chains';
import { saleAbi } from '../web/src/lib/abi.ts';
import { open, rpc, sleep } from './browser.mjs';

const UPSTREAM = process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet.publicnode.com';
// The sale recorded in docs/evidence, at the block of its close().
const SALE = '0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E';
const BLOCK = '149201737';
const RPC = 'http://127.0.0.1:8546';
const APP = 'http://127.0.0.1:5197/';
const root = new URL('..', import.meta.url);
const out = mkdtempSync(join(tmpdir(), 'sotto-build-'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };

execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', out, '--emptyOutDir'], {
  cwd: new URL('web/', root), env: { ...process.env, VITE_RPC_URL: RPC }, stdio: 'ignore', timeout: 240_000,
});
const server = createServer((req, res) => {
  const path = normalize(new URL(req.url, APP).pathname);
  const file = join(out, path === '/' ? 'index.html' : path);
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(5197, '127.0.0.1');
const node = spawn(process.execPath, [
  'node_modules/hardhat/dist/src/cli.js', 'node', '--network', 'hardhatMainnet', '--port', '8546',
  '--chain-id', '97', '--fork', UPSTREAM, '--fork-block-number', BLOCK,
], { cwd: root, stdio: 'ignore' });
const cleanup = () => {
  node.kill();
  server.close();
  rmSync(out, { recursive: true, force: true });
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGALRM']) process.on(signal, () => { cleanup(); process.exit(1); });

const client = createPublicClient({ chain: bscTestnet, transport: http(RPC, { timeout: 60_000 }) });
const read = (functionName, args) => client.readContract({ address: SALE, abi: saleAbi, functionName, args });
const pages = [];
const browser = async (address) => {
  await rpc(RPC, 'hardhat_impersonateAccount', [address]);
  await rpc(RPC, 'hardhat_setBalance', [address, '0xde0b6b3a7640000']);
  const page = await open({ app: APP, rpcUrl: RPC, address });
  pages.push(page);
  await page.go(`#/sale/${SALE}`);
  await page.connect();
  return page;
};

let failed = 0;
try {
  // A node already on this port would be tested instead of the fork.
  if (await rpc(RPC, 'eth_chainId').then(() => true, () => false)) throw new Error(`${RPC} is already in use`);
  for (let i = 0; ; i++) {
    if (await rpc(RPC, 'eth_chainId').then(() => true, () => false)) break;
    if (i > 120) throw new Error('the fork did not start');
    await sleep(500);
  }
  assert.equal(await read('phase'), 1, 'the sale should be waiting for its certificate at this block');

  const anyone = await browser('0x1111111111111111111111111111111111111111');
  let started = Date.now();
  await anyone.click('Settle this sale');
  await anyone.seen('Every winner pays this price', 300_000);
  assert.equal(await read('phase'), 2);
  console.log('ok  settle: live relayer decryption in the browser, finalize on the fork', `${Math.round((Date.now() - started) / 1000)} s`);
  if (process.env.SHOTS) await anyone.shot(join(process.env.SHOTS, 'fork-settled.png'));

  const { bidder } = await read('getBid', [0n]);
  const winner = await browser(bidder);
  started = Date.now();
  await winner.click('Claim tokens and refund');
  await winner.waitFor(`[...document.querySelectorAll('[aria-labelledby=mine-title] tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
  assert.equal((await read('getBid', [0n])).claimed, true);
  console.log('ok  claim: from the bidder page on the fork', `${Math.round((Date.now() - started) / 1000)} s`);
  if (process.env.SHOTS) await winner.shot(join(process.env.SHOTS, 'fork-claimed.png'));
  assert.deepEqual(pages.flatMap((p) => p.errors), []);
} catch (e) {
  failed = 1;
  console.log('FAIL', e.message.slice(0, 1500));
} finally {
  for (const p of pages) await p.close();
  cleanup();
}
process.exit(failed);
