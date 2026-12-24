// Clicks through the web app's money paths in headless Chrome with a simulated injected wallet: open, bid, deadline,
// settle, launch, claim, redeem, and the refund and retry paths. Local chain, stand-in Portal, mock encryption.
//   node scripts/check-web-flow.mjs           (needs `npm run compile`; starts and stops its own chain and web server)
//   node scripts/check-web-flow.mjs flap      only one of: flap, refund, retry, sale
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi } from 'viem';
import { hardhat } from 'viem/chains';
import { saleAbi } from '../web/src/lib/abi.ts';
import { open, rpc, sleep } from './browser.mjs';

const RPC = 'http://127.0.0.1:8545';
const APP = 'http://127.0.0.1:5199/';
const root = new URL('..', import.meta.url);
const deploymentsFile = new URL('web/src/deployments.json', root);
const before = readFileSync(deploymentsFile, 'utf8');
const children = [];
const start = (cwd, args, env = {}) => {
  children.push(spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: 'ignore' }));
};
const cleanup = () => {
  children.forEach((c) => c.kill());
  writeFileSync(deploymentsFile, before);
};
// A time limit or Ctrl+C must not leave the chain and the web server behind.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGALRM']) process.on(signal, () => { cleanup(); process.exit(1); });
const up = async (probe, what) => {
  for (let i = 0; i < 240; i++) {
    if (await probe().then(() => true, () => false)) return;
    await sleep(500);
  }
  throw new Error(`${what} did not start`);
};
const run = (script) => execFileSync(process.execPath, [script], { cwd: root, env: { ...process.env, CHAIN: 'local' }, stdio: 'ignore', timeout: 120_000 });
const later = async (seconds) => {
  await rpc(RPC, 'evm_increaseTime', [seconds]);
  await rpc(RPC, 'evm_mine');
};

/** A Launcher with `budgets` sealed bids from the page, then past the deadline. */
async function round(page, budgets, { shield = true } = {}) {
  await page.go('#/flap');
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  // Under load the text can show before the new launch's own page is up.
  await page.waitFor(`location.hash.startsWith('#/flap/0x') && !!document.querySelector('#budget')`, 'the bid form');
  if (budgets.length && shield && !(await page.js(`document.querySelector('form button.seal').disabled === false`))) {
    await page.click('Make 5 BNB confidential');
    await page.waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
  }
  for (const [i, budget] of budgets.entries()) {
    await page.type('#budget', budget);
    await page.click('Seal bid');
    await page.waitFor(`document.querySelectorAll('#mine tbody tr').length === ${i + 1}`, 'the bid row');
    await page.done();
  }
  await later(3700);
  return page.js('location.hash');
}

const statuses = (page) => page.js(`[...document.querySelectorAll('#mine tbody tr')].map((r) => r.lastElementChild.innerText)`);

const checks = {
  async flap(page) {
    await round(page, ['1.5', '1', '2']);
    await page.click('Close and settle');
    await page.seen('Every winner pays this price');
    await page.click('Unwrap the raise');
    await page.seen('The Launcher holds');
    await page.click('Launch on the stand-in Portal');
    await page.seen('went into the pool');
    await page.click('Claim vouchers and refund');
    await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
    await page.click('Show my bids');
    await page.waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted fills');
    await page.click('Redeem for the token');
    await page.seen('You hold');
  },

  async refund(page) {
    // Nobody bids: closing the round must not end in an error.
    await round(page, []);
    await page.click('Close and settle');
    await page.seen('Nothing was sold');
    assert.equal(await page.js(`document.querySelector('.task .error')?.innerText ?? ''`), '');
    // A bid above the confidential balance counts as zero, so the sale fails: the bidder must be able to claim.
    await round(page, ['50']);
    await page.click('Close and settle');
    await page.seen('Nothing was sold');
    await page.click('Claim my refund');
    await page.done();
    await page.waitFor(`document.querySelector('#mine tbody tr').innerText.includes('Claimed')`, 'the refund');
    assert.deepEqual(await statuses(page), ['Claimed']);
  },

  async retry(page) {
    // The wallet refuses the second transaction of each two-step move; pressing the button again must finish it.
    await round(page, ['1.5', '1', '2']);
    await page.click('Close and settle');
    await page.seen('Every winner pays this price');
    await page.js('window.__rejectTx = 2');
    await page.click('Unwrap the raise');
    assert.match(await page.idle(), /reject|declined|refused|cancel/i);
    // As if somebody else picks it up: nothing about the open request is left in this browser.
    await page.js('localStorage.clear()');
    await page.click('Unwrap the raise');
    await page.seen('The Launcher holds', 30_000);
    await page.click('Launch on the stand-in Portal');
    await page.seen('went into the pool');
    await page.click('Claim vouchers and refund');
    await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
    await page.js('window.__rejectTx = 2');
    await page.click('Redeem for the token');
    assert.match(await page.idle(), /reject|declined|refused|cancel/i);
    await page.click('Redeem for the token');
    await page.seen('You hold', 30_000);
  },

  // The plain Sotto sale page: its own Settle, Claim and Unwrap buttons, on a sale opened and bid on from the site.
  async sale(page) {
    await page.go('#/launch');
    await page.type('input[placeholder="Murmur"]', 'Murmur');
    await page.type('input[placeholder="MURMUR"]', 'MUR');
    await page.click('Open the sale');
    await page.seen('Place a sealed bid');
    await page.click('1,000');
    await page.done();
    for (const [i, budget] of ['150', '200'].entries()) {
      await page.type('#budget', budget);
      await page.click('Seal bid');
      await page.waitFor(`document.querySelectorAll('[aria-labelledby=mine-title] tbody tr').length === ${i + 1}`, 'the bid row');
      await page.done();
    }
    await later(3700);
    await page.go(await page.js('location.hash'));
    await page.click('Settle this sale');
    await page.seen('Every winner pays this price');
    await page.click('Claim tokens and refund');
    await page.waitFor(`[...document.querySelectorAll('[aria-labelledby=mine-title] tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
    await page.click('Show my bids');
    await page.waitFor(`!document.querySelector('[aria-labelledby=mine-title] .redacted')`, 'decrypted fills');
    // The wallet refuses the second step of the unwrap; pressing the button again must finish it.
    await page.js('window.__rejectTx = 2');
    await page.click('Unwrap to public');
    assert.match(await page.idle(), /reject|declined|refused|cancel/i);
    await page.js('localStorage.clear()');
    await page.click('Unwrap to public');
    await page.done(30_000);
    const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
    const sale = (await page.js('location.hash')).split('/').at(-1);
    assert.ok(await publicBalanceOfSaleToken(sale, wallet) > 0n, 'the tokens did not arrive in the wallet');
  },
};

async function publicBalanceOfSaleToken(sale, wallet) {
  const abi = parseAbi(['function underlying() view returns (address)', 'function balanceOf(address) view returns (uint256)']);
  const client = createPublicClient({ chain: hardhat, transport: http(RPC) });
  const config = await client.readContract({ address: sale, abi: saleAbi, functionName: 'config' });
  const token = await client.readContract({ address: config.saleToken, abi, functionName: 'underlying' });
  return client.readContract({ address: token, abi, functionName: 'balanceOf', args: [wallet] });
}

const only = process.argv.slice(2);
// A misspelt name must not pass by running nothing.
for (const name of only) assert.ok(name in checks, `unknown check: ${name}`);
let failed = 0;
try {
  // Anything already on these ports would be tested instead of this checkout.
  for (const url of [RPC, APP]) if (await fetch(url).then(() => true, () => false)) throw new Error(`${url} is already in use`);
  start(root, ['node_modules/hardhat/dist/src/cli.js', 'node', '--network', 'hardhatMainnet', '--port', '8545']);
  await up(() => rpc(RPC, 'eth_chainId'), 'the local chain');
  run('scripts/flap-local.mjs');
  run('scripts/deploy.mjs');
  start(new URL('web/', root), ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5199', '--strictPort'], { VITE_CHAIN: 'local' });
  await up(() => fetch(APP), 'the web server');
  const accounts = await rpc(RPC, 'eth_accounts');
  for (const [i, [name, check]] of Object.entries(checks).entries()) {
    if (only.length && !only.includes(name)) continue;
    // A fresh browser and a fresh account for each check.
    const page = await open({ app: APP, rpcUrl: RPC, address: accounts[10 + i] });
    try {
      await page.go('#/flap');
      await page.connect();
      await check(page);
      assert.deepEqual(page.errors, []);
      console.log('ok ', name);
    } catch (e) {
      failed++;
      console.log('FAIL', name, '\n', e.message);
    } finally {
      await page.close();
    }
  }
} finally {
  cleanup();
}
process.exit(failed ? 1 : 0);
