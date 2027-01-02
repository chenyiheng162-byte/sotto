// Clicks through the web app's money paths in headless Chrome with a simulated injected wallet: open, bid, deadline,
// settle, launch, claim, redeem, and the refund and retry paths. Local chain, stand-in Portal, mock encryption.
//   node scripts/check-web-flow.mjs           (needs `npm run compile`; starts and stops its own chain and web server)
//   node scripts/check-web-flow.mjs flap      only one of: flap, refund, retry, sale, abort, failed, share, lost, stale, balance, race, unread, gave, void
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, http, parseAbi } from 'viem';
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
  for (let i = 0; i < 600; i++) {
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
    // The new-launch form holds a symbol to the same rule as the plain launch form.
    const shut = () => page.js(`document.querySelector('#flap-symbol').closest('form').querySelector('button').disabled`);
    await page.go('#/flap');
    await page.type('#flap-symbol', 'M R');
    await page.seen('Use 2 to 11 letters or digits for the symbol.');
    assert.equal(await shut(), true, 'a launch with a bad symbol can be sent');
    await page.type('#flap-symbol', 'MUR');
    await page.waitFor(`document.querySelector('#flap-symbol').closest('form').querySelector('button').disabled === false`, 'the open button');
    await round(page, ['1.5', '1', '2']);
    await page.click('Close and settle');
    await page.seen('Every winner pays this price');
    await page.click('Unwrap the raise');
    await page.seen('The Launcher holds');
    await page.click('Launch on the stand-in Portal');
    await page.seen('went into the pool');
    await page.click('Claim vouchers and refund');
    await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
    // A slow decryption says so and cannot be started twice; afterwards the button has nothing left to do.
    const show = () => page.js(`(() => { const b = document.querySelector('#mine .panel-head button'); return b ? [b.innerText, b.disabled] : null; })()`);
    await holdSignature(page);
    await page.click('Show my bids');
    await page.waitFor(`window.__held === true`, 'the signature request');
    assert.deepEqual(await show(), ['Decrypting…', true], 'a second decryption can start while one is running');
    await page.js('window.__release()');
    await page.waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted fills');
    assert.equal(await show(), null, 'the show button stays after the bids are shown');
    await page.click('Redeem for the token');
    await page.seen('You hold');
    // The second step is refused: the button stays, to finish it. Once everything is out it is not offered again.
    const unwrapOffered = () => page.js(`[...document.querySelectorAll('#mine button')].some((b) => b.innerText === 'Unwrap leftover confidential WBNB')`);
    await page.js('window.__rejectTx = 2');
    await page.click('Unwrap leftover confidential WBNB');
    assert.match(await page.idle(), /reject|declined|refused|cancel/i);
    assert.equal(await unwrapOffered(), true, 'an unfinished unwrap lost its button');
    await page.click('Unwrap leftover confidential WBNB');
    await page.done(30_000);
    await page.waitFor(`![...document.querySelectorAll('button')].some((b) => b.innerText === 'Unwrap leftover confidential WBNB')`, 'the leftover button to go');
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
    // Finish the unwrap, then refuse the approval: trying again must not pay to unwrap the empty balance.
    await page.js('window.__rejectTx = 2');
    await page.click('Redeem for the token');
    await page.waitFor(`document.querySelectorAll('#mine .task li').length === 4 && !!document.querySelector('#mine .task .error')`, 'the refused approval');
    await page.click('Redeem for the token');
    await page.seen('You hold', 30_000);
    await page.waitFor(`!document.querySelector('#mine .task li.doing')`, 'the last step');
    assert.equal(await page.js(`document.querySelectorAll('#mine .task li').length`), 2, 'the empty balance was unwrapped again');
  },

  // The plain Sotto sale page: its own Settle, Claim and Unwrap buttons, on a sale opened and bid on from the site.
  async sale(page) {
    await page.go('#/launch');
    await page.type('input[placeholder="Murmur"]', 'Murmur');
    await page.type('input[placeholder="MURMUR"]', 'MUR');
    await page.click('Open the sale');
    await page.seen('Place a sealed bid');
    await holdReads(page);
    await page.click('1,000');
    await checkPendingWrap(page);
    await page.done();
    await page.type('#budget', '0');
    await page.seen('Enter an amount such as 250');
    for (const [i, budget] of ['150', '200'].entries()) {
      await page.type('#budget', budget);
      // The first bid is held at the chain read: another price or amount must not look like part of it.
      if (i === 0) await holdBid(page);
      await page.click('Seal bid');
      if (i === 0) {
        await checkPendingBid(page);
        const summary = () => page.js(`document.querySelector('[aria-labelledby=bid-title] .summary').innerText`);
        await page.waitFor(`!!document.querySelector('.task li.doing')`, 'the sealing steps');
        const sealing = await summary();
        assert.match(sealing, /^Sealing this bid: up to 150\.00 USDC with a limit of /);
        await page.js(`document.querySelector('.ladder button[aria-pressed=false]').click()`);
        await page.type('#budget', '9');
        assert.equal(await summary(), sealing, 'the summary followed a change that does not reach the bid');
        assert.equal(await page.js(`document.querySelector('#budget').value`), '150', 'the amount could be edited while sealing');
        await page.js('window.__release()');
      }
      await page.waitFor(`document.querySelectorAll('[aria-labelledby=mine-title] tbody tr').length === ${i + 1}`, 'the bid row');
      await page.done();
    }
    await later(3700);
    await page.go(await page.js('location.hash'));
    await page.click('Settle this sale');
    await page.seen('Every winner pays this price');
    // The settled page stacks two panels beside the ladder: they must not run into each other.
    const gap = await page.js(`(() => {
      const [first, second] = [...document.querySelectorAll('.side > .panel')].map((p) => p.getBoundingClientRect());
      return second.top - first.bottom;
    })()`);
    assert.ok(gap >= 16, `the result panels are ${gap}px apart`);
    await page.click('Claim tokens and refund');
    await page.waitFor(`[...document.querySelectorAll('[aria-labelledby=mine-title] tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
    await page.click('Show my bids');
    await page.waitFor(`!document.querySelector('[aria-labelledby=mine-title] .redacted')`, 'decrypted fills');
    // The wallet refuses the second step of the unwrap; pressing the button again must finish it.
    await page.js('window.__rejectTx = 2');
    await page.click('Unwrap to public');
    assert.match(await page.idle(), /reject|declined|refused|cancel/i);
    // Without the saved request it is looked up on chain.
    await page.js(`Object.keys(localStorage).filter((k) => k.startsWith('sotto.unwrap.')).forEach((k) => localStorage.removeItem(k))`);
    await page.click('Unwrap to public');
    await page.done(30_000);
    const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
    const sale = (await page.js('location.hash')).split('/').at(-1);
    assert.ok(await publicBalanceOfSaleToken(sale, wallet) > 0n, 'the tokens did not arrive in the wallet');
    assert.equal(await page.has('Unwrap to public MUR'), false, 'the unwrap button is still offered after everything was unwrapped');
    // A reload forgets what the page saw: it must still not offer to unwrap an empty balance.
    await page.cdp('Page.reload');
    await sleep(500);
    await page.connect();
    await page.waitFor(`[...document.querySelectorAll('[aria-labelledby=mine-title] tbody tr')].filter((r) => r.innerText.includes('Claimed')).length === 2`, 'the bids after a reload');
    await sleep(3000);
    assert.equal(await page.has('Unwrap to public MUR'), false, 'the unwrap button is back after a reload');
  },
};

const disabled = (page, text) => page.js(`[...document.querySelectorAll('button')].find((b) => b.innerText === ${JSON.stringify(text)})?.disabled`);

/** A closed round that somebody aborted, with this wallet's vouchers claimed. Returns the Launcher's address. */
async function aborted(page) {
  const hash = await round(page, ['1.5', '1', '2']);
  const launcher = hash.split('/').at(-1);
  await page.click('Close and settle');
  await page.seen('Every winner pays this price');
  await page.click('Unwrap the raise');
  await page.seen('The Launcher holds');
  await page.done();
  assert.equal(await disabled(page, 'Abort the launch and open refunds'), true, 'abort is offered inside the grace period');
  await later(14 * 86_400);
  // The click waits for the page to see the new chain time and enable the button.
  await page.click('Abort the launch and open refunds');
  await page.seen('Refunds are open');
  const offered = (text) => page.js(`[...document.querySelectorAll('button')].some((b) => b.innerText === ${JSON.stringify(text)})`);
  for (const gone of ['Launch on the stand-in Portal', 'Unwrap the raise']) assert.equal(await offered(gone), false, `"${gone}" is offered after abort()`);
  await page.click('Claim vouchers and refund');
  await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
  return launcher;
}

// The launch never happens and anyone calls abort(): the page offers the raise back instead of a launch.
checks.abort = async (page) => {
  const launcher = await aborted(page);
  const offered = (text) => page.js(`[...document.querySelectorAll('button')].some((b) => b.innerText === ${JSON.stringify(text)})`);
  await page.click('Redeem vouchers for WBNB');
  await page.seen('No vouchers from this sale are left');
  assert.equal(await offered('Redeem vouchers for WBNB'), false, 'the button is still offered after redeeming');
  const client = createPublicClient({ chain: hardhat, transport: http(RPC) });
  const abi = parseAbi(['function voucher() view returns (address)', 'function asset() view returns (address)', 'function balanceOf(address) view returns (uint256)']);
  const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
  const of = async (which) => client.readContract({
    address: await client.readContract({ address: launcher, abi, functionName: which }), abi, functionName: 'balanceOf', args: [wallet] });
  assert.equal(await of('voucher'), 0n, 'vouchers are still in the wallet');
  assert.ok(await of('asset') > 0n, 'no WBNB arrived');
  // A reload forgets what the page saw: it must still not offer to redeem the same vouchers again.
  await page.cdp('Page.reload');
  await sleep(500);
  await page.connect();
  await page.seen('No vouchers from this sale are left', 30_000);
  assert.equal(await offered('Redeem vouchers for WBNB'), false, 'the button is back after a reload');
};

// Somebody else outbids this wallet: it gets no vouchers, so the page offers nothing to redeem.
checks.lost = async (page) => {
  await page.go('#/flap');
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  await page.waitFor(`location.hash.startsWith('#/flap/0x') && !!document.querySelector('#budget')`, 'the bid form');
  const hash = await page.js('location.hash');
  const bid = async (who, budget) => {
    await who.click('Make 5 BNB confidential');
    await who.waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
    await who.type('#budget', budget);
    await who.click('Seal bid');
    await who.waitFor(`document.querySelectorAll('#mine tbody tr').length === 1`, 'the bid row');
    await who.done();
  };
  // The lowest price on the ladder, which is listed last.
  await page.js(`[...document.querySelectorAll('.ladder button')].at(-1).click()`);
  await bid(page, '0.5');
  const rival = await open({ app: APP, rpcUrl: RPC, address: accounts.at(-2) });
  try {
    await rival.go(hash);
    await rival.connect();
    await bid(rival, '4.5');
  } finally {
    await rival.close();
  }
  await later(3700);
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
  assert.equal(await page.js(`document.querySelector('#mine tbody tr').cells[4].innerText`), '0');
  await page.seen('there is nothing to redeem', 10_000);
  assert.equal(await page.js(`[...document.querySelectorAll('button')].some((b) => b.innerText.includes('Redeem'))`), false, 'Redeem is offered to a bidder who won nothing');
};

// A plain sale that sells nothing: once the issuer has the tokens back, the page stops offering to take them.
checks.failed = async (page) => {
  const reclaim = `[...document.querySelectorAll('button')].some((b) => b.innerText === 'Take back my tokens')`;
  const openSale = async () => {
    await page.go('#/launch');
    await page.type('input[placeholder="Murmur"]', 'Murmur');
    await page.type('input[placeholder="MURMUR"]', 'MUR');
    await page.click('Open the sale');
    await page.seen('Place a sealed bid');
  };
  await openSale();
  await later(3700);
  await page.go(await page.js('location.hash'));
  await page.seen('Nobody bid.');
  await page.click('Close this sale');
  await page.seen('Nothing was sold');
  await page.click('Take back my tokens');
  await page.seen('have been returned to the issuer');
  assert.equal(await page.js(reclaim), false, 'the button is still offered after the tokens went back');

  // A sale nobody settled for 7 days can be voided from its page.
  await openSale();
  await page.click('1,000');
  await page.done();
  await page.type('#budget', '150');
  await page.click('Seal bid');
  await page.waitFor(`document.querySelectorAll('[aria-labelledby=mine-title] tbody tr').length === 1`, 'the bid row');
  await page.done();
  await later(3700 + 7 * 86_400);
  await page.go(await page.js('location.hash'));
  await page.click('Void the sale and refund everyone');
  await page.seen('Nothing was sold');
  await page.click('Claim my refund');
  await page.waitFor(`document.querySelector('[aria-labelledby=mine-title] tbody tr').innerText.includes('Claimed')`, 'the refund');
};

// The bidder names an auditor in the page; the auditor, in another browser, reads exactly those bids.
checks.share = async (page) => {
  const auditor = accounts.at(-1);
  const answers = `[...document.querySelectorAll('.access tbody tr')].map((r) => [...r.cells].slice(1).map((c) => c.innerText).join(', '))`;
  const shared = `[...document.querySelectorAll('[aria-labelledby=shared-title] tbody tr')].map((r) => [...r.cells].slice(1, 5).map((c) => c.innerText))`;
  const share = async () => {
    await page.js(`document.querySelector('[aria-labelledby=mine-title] details').open = true`);
    await page.type('[aria-label="Address to share with"]', auditor);
    await page.type('[aria-label="Check another address"]', auditor);
    await page.click('Share bids');
    await page.done();
    // The bidder's own page shows the new reader without a reload.
    await page.waitFor(`(${answers})[0]?.endsWith(', Yes')`, 'the grant in the access table of the bidder');
  };
  await page.go('#/launch');
  await page.type('input[placeholder="Murmur"]', 'Murmur');
  await page.type('input[placeholder="MURMUR"]', 'MUR');
  await page.click('Open the sale');
  await page.seen('Place a sealed bid');
  await page.click('1,000');
  await page.done();
  await page.type('#budget', '250');
  await page.click('Seal bid');
  await page.waitFor(`document.querySelectorAll('[aria-labelledby=mine-title] tbody tr').length === 1`, 'the bid row');
  await page.done();
  const hash = await page.js('location.hash');

  const reader = await open({ app: APP, rpcUrl: RPC, address: auditor });
  const visit = async () => {
    await reader.cdp('Page.navigate', { url: 'about:blank' });
    await reader.go(hash);
    await reader.connect();
    await reader.waitFor(`document.querySelectorAll('.access tbody tr').length === 1`, 'the access table');
  };
  const reads = async () => {
    await reader.click('Read these bids');
    await reader.waitFor(`!document.querySelector('[aria-labelledby=shared-title] .redacted')`, 'the shared values');
    return (await reader.js(shared))[0];
  };
  try {
    await visit();
    await reader.type('[aria-label="Check another address"]', auditor);
    await reader.waitFor(`(${answers})[0].split(', ').length === 4`, 'the auditor column');
    // This account opened the sale and bid on it, so it is the issuer too.
    assert.equal((await reader.js(answers))[0], 'Yes, Yes, No, No');
    assert.equal(await reader.js(`!!document.querySelector('#shared-title')`), false);
    // Half an address is refused, and nothing says it is still being read.
    await reader.type('[aria-label="Check another address"]', '0x12');
    await reader.seen('That is not an address.');
    assert.equal(await reader.js(`document.body.innerText.includes('Reading the access list')`), false);
    await reader.type('[aria-label="Check another address"]', auditor);
    await reader.waitFor(`(${answers})[0]?.split(', ').length === 4`, 'the auditor column again');

    await share();
    // The auditor's page was already open: one click finds the grant and the bid, without a reload.
    await reader.click('Check again');
    await reader.waitFor(`(${answers})[0]?.endsWith(', Yes')`, 'the grant in the access table');
    await reader.waitFor(`!!document.querySelector('#shared-title')`, 'the bid shared with the auditor');
    // Pasting another address must never leave the auditor's "Yes" next to it, not even for a moment.
    const swapped = await reader.js(`(async () => {
      const input = document.querySelector('[aria-label="Check another address"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '0x000000000000000000000000000000000000dEaD');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const seen = [];
      for (let i = 0; i < 6000 && seen.at(-1) !== 'Yes, Yes, No, No'; i++) {
        // The first look comes before any answer about the new address can have arrived.
        await new Promise((r) => setTimeout(r, i ? 10 : 0));
        const now = (${answers})[0];
        if (now !== seen.at(-1)) seen.push(now);
      }
      return seen;
    })()`);
    assert.deepEqual(swapped.filter((s) => s !== 'Yes, Yes, No'), ['Yes, Yes, No, No']);
    const [limit, budget, spent, received] = await reads();
    assert.notEqual(limit, '–');
    assert.deepEqual([budget, spent, received], ['250.00', '–', '–']);

    // Claiming adds two values that the first grant did not cover.
    await later(3700);
    await page.go(hash);
    await page.click('Settle this sale');
    await page.seen('Every winner pays this price');
    // The settled page stacks two panels beside the ladder: they must not run into each other.
    const gap = await page.js(`(() => {
      const [first, second] = [...document.querySelectorAll('.side > .panel')].map((p) => p.getBoundingClientRect());
      return second.top - first.bottom;
    })()`);
    assert.ok(gap >= 16, `the result panels are ${gap}px apart`);
    await page.click('Claim tokens and refund');
    await page.waitFor(`document.querySelector('[aria-labelledby=mine-title] tbody tr')?.innerText.includes('Claimed')`, 'the claim');
    await visit();
    await reader.type('[aria-label="Check another address"]', auditor);
    await reader.waitFor(`(${answers})[0].endsWith(', Partly')`, 'a partial grant');
    assert.deepEqual((await reads()).slice(1), ['250.00', '–', '–']);
    await share();
    await visit();
    const all = await reads();
    assert.equal(all[1], '250.00');
    assert.ok(!all.includes('–'), all.join(' '));
    if (process.env.SHOTS) await reader.shot(`${process.env.SHOTS}/auditor.png`);
    assert.deepEqual(reader.errors, []);
  } finally {
    await reader.close();
  }
};

// Keep the first chain read pending, before a wallet could ask for a signature.
async function holdReads(page) {
  await page.js(`{
    const real = window.fetch;
    const gate = new Promise((resolve) => { window.__release = () => { window.fetch = real; resolve(); }; });
    window.fetch = async (...args) => { await gate; return real(...args); };
  } true`);
}

// Keep the wallet's signature request unanswered; everything else goes through.
async function holdSignature(page) {
  await page.js(`{
    const real = window.fetch;
    const gate = new Promise((resolve) => { window.__release = () => { window.fetch = real; resolve(); }; });
    window.fetch = async (...args) => {
      if (String(args[1]?.body).includes('eth_signTypedData')) { window.__held = true; await gate; }
      return real(...args);
    };
  } true`);
}

async function checkPendingWrap(page) {
  assert.equal(await page.js(`document.querySelector('#budget').closest('.panel').querySelector('button.secondary').disabled`), true, 'a second wrap can start during the chain read');
  await page.js('window.__release()');
}

async function holdBid(page) {
  await page.waitFor(`!document.querySelector('#budget').closest('form').querySelector('button.seal').disabled`, 'the balance to refresh');
  await holdReads(page);
}

async function checkPendingBid(page) {
  assert.equal(await page.js(`document.querySelector('#budget').readOnly`), true, 'budget editable while checking the operator');
  assert.equal(await page.js(`document.querySelector('form button.seal').disabled`), true, 'a second bid can start during the chain read');
  assert.equal(await page.js(`document.querySelector('#budget').closest('.panel').querySelector('button.secondary').disabled`), true, 'a wrap can start during the chain read');
}

// Inputs changed while something is being encrypted: the page must not pass the old values off as the new ones.
checks.stale = async (page) => {
  await page.go('#/launch');
  await page.type('input[placeholder="Murmur"]', 'Murmur');
  await page.type('input[placeholder="MURMUR"]', 'MUR');
  await page.click('Open the sale');
  await page.seen('Place a sealed bid');
  // A balance decrypted slowly, with more wrapped meanwhile: the old figure must not be shown as the new balance.
  await page.click('1,000');
  await page.done();
  const balance = () => page.js(`document.querySelector('[aria-labelledby=bid-title] .balance').innerText`);
  await holdSignature(page);
  await page.click('Show my balance');
  await page.waitFor(`window.__held === true`, 'the signature request');
  await page.click('1,000');
  await page.done();
  await page.js('window.__release()');
  await page.waitFor(`!document.querySelector('[aria-labelledby=bid-title] .balance').innerText.includes('Decrypting')`, 'the decryption');
  assert.doesNotMatch(await balance(), /1,000\.00/, 'the balance from before the second wrap is shown');
  await page.click('Show my balance');
  await page.waitFor(`document.querySelector('[aria-labelledby=bid-title] .balance').innerText.includes('2,000.00')`, 'the new balance');
  await page.click('Disconnect');
  await page.seen('Try it without a wallet');
  await holdReads(page);
  await page.click('Encrypt only');
  await page.waitFor(`!!document.querySelector('.task li.doing')`, 'the encryption step');
  await page.type('#try-budget', '9');
  await page.js('window.__release()');
  await page.done();
  assert.equal(await page.js(`!!document.querySelector('.sealed-result')`), false, 'a result for the old amount appeared');
  await page.click('Encrypt only');
  await page.waitFor(`!!document.querySelector('.sealed-result')?.innerText.includes('9.00 USDC')`, 'the result for the new amount');

  // The Flap bid form, held at the chain read: another price must not look like part of the bid being sealed.
  await page.connect();
  await page.go('#/flap');
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  await page.waitFor(`location.hash.startsWith('#/flap/0x') && !!document.querySelector('#budget')`, 'the bid form');
  await holdReads(page);
  await page.click('Make 5 BNB confidential');
  await checkPendingWrap(page);
  await page.waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
  await page.type('#budget', '0');
  await page.seen('Enter an amount such as 0.0015');
  await page.type('#budget', '1.5');
  await holdBid(page);
  await page.click('Seal bid');
  await checkPendingBid(page);
  const note = () => page.js(`document.querySelector('#budget').closest('.panel').querySelector('p.fine').innerText`);
  await page.waitFor(`!!document.querySelector('.task li.doing')`, 'the sealing steps');
  const sealing = await note();
  assert.match(sealing, /^Sealing this bid: up to 1\.50 BNB with a limit of /);
  await page.js(`document.querySelector('.ladder button[aria-pressed=false]').click()`);
  assert.equal(await note(), sealing, 'the price shown followed a click that does not reach the bid');
  await page.js('window.__release()');
  await page.waitFor(`document.querySelectorAll('#mine tbody tr').length === 1`, 'the bid row');
  await page.done();
};

// The node does not answer for the balance or the bids: that is not the same as having none, and each can be read again.
checks.balance = async (page) => {
  await page.go('#/launch');
  await page.type('input[placeholder="Murmur"]', 'Quiet');
  await page.type('input[placeholder="MURMUR"]', 'QUI');
  await page.click('Open the sale');
  await page.seen('Place a sealed bid');
  await page.click('1,000');
  await page.done();
  await page.type('#budget', '10');
  await page.click('Seal bid');
  await page.waitFor(`document.querySelectorAll('[aria-labelledby=mine-title] tbody tr').length === 1`, 'the bid row');
  await page.done();
  // The node refuses one read and the sale is opened afresh.
  const refuse = async (signature, arg, length = 10) => {
    const selector = encodeFunctionData({ abi: parseAbi([signature]), args: [arg] }).slice(0, length);
    await page.js(`{
      const real = window.fetch;
      window.fetch = async (url, init) => {
        const body = String(init?.body);
        if (body.includes('${selector}')) {
          const { id } = JSON.parse(body);
          return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32005, message: 'rate limit exceeded' } }), { headers: { 'content-type': 'application/json' } });
        }
        return real(url, init);
      };
      window.__answer = () => { window.fetch = real; };
      const sale = location.hash;
      location.hash = '#/how';
      setTimeout(() => { location.hash = sale; }, 300);
    } true`);
  };
  const text = () => page.js('document.body.innerText');

  await refuse('function confidentialBalanceOf(address) view returns (bytes32)', accounts[0]);
  await page.seen('Could not read your private balance.');
  assert.ok(!(await text()).includes('None yet'), 'an unread balance is shown as none');
  assert.ok(!(await text()).includes('You need private USDC'), 'an unread balance is shown as none');
  await page.js('window.__answer()');
  await page.click('Read again');
  await page.seen('Show my balance');

  // Without a wallet, so that the sale itself loads: the page also reads this wallet's own bids.
  await page.click('Disconnect');
  await refuse('function getBid(uint256) view returns (uint256)', 0n);
  await page.seen('Could not read the bids.');
  await page.js('window.__answer()');
  await page.click('Read the bids again');
  await page.waitFor(`document.querySelectorAll('[aria-labelledby=chain-title] tbody tr').length === 1`, 'the stored bid');

  // The Flap page's bid form says so too.
  await page.go('#/flap');
  await page.connect();
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  await page.waitFor(`location.hash.startsWith('#/flap/0x') && !!document.querySelector('#budget')`, 'the bid form');
  await refuse('function confidentialBalanceOf(address) view returns (bytes32)', accounts[0]);
  await page.seen('Could not read your confidential balance.');
  await page.js('window.__answer()');
  await page.click('Read again');
  await page.waitFor(`!document.body.innerText.includes('Could not read your confidential balance.')`, 'the balance');

  // And so does "Your bids", for the vouchers and tokens the wallet holds.
  await page.click('Make 5 BNB confidential');
  await page.waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
  await page.type('#budget', '1');
  await page.click('Seal bid');
  await page.waitFor(`document.querySelectorAll('#mine tbody tr').length === 1`, 'the bid row');
  await page.done();
  // Only this wallet's own balance: the launch itself reads other balances with the same function.
  const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
  await refuse('function balanceOf(address) view returns (uint256)', wallet, 74);
  await page.seen('Could not read what this wallet holds from this sale.');
  await page.js('window.__answer()');
  await page.click('Read my holdings again');
  await page.waitFor(`!document.body.innerText.includes('Could not read what this wallet holds')`, 'the holdings');
};

// Somebody else's launch lands first: the page must open the one this wallet created.
checks.race = async (page) => {
  await page.go('#/flap');
  await page.js(`{
    const real = window.fetch;
    window.fetch = async (url, init) => {
      const body = String(init?.body);
      if (body.includes('eth_sendTransaction')) {
        window.fetch = real;
        const call = JSON.parse(body);
        call.params[0] = { ...call.params[0], from: ${JSON.stringify(accounts.at(-3))} };
        await real(url, { ...init, body: JSON.stringify(call) });
      }
      return real(url, init);
    };
  } true`);
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  await page.waitFor(`location.hash.startsWith('#/flap/0x')`, 'the new launch');
  const client = createPublicClient({ chain: hardhat, transport: http(RPC) });
  const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
  const events = await client.getLogs({
    event: parseAbi(['event LauncherOpened(address indexed creator, address indexed sale, address indexed voucher)'])[0],
    fromBlock: 0n,
  });
  assert.equal(events.at(-2).args.creator.toLowerCase(), accounts.at(-3).toLowerCase(), 'the other launch did not land first');
  assert.equal(events.at(-1).args.creator.toLowerCase(), wallet.toLowerCase());
  assert.equal((await page.js('location.hash')).split('/').at(-1).toLowerCase(), events.at(-1).address.toLowerCase(), 'the page opened another launch');
};

// The node stops answering what the sale owes the Launcher: that is not the same as owing nothing.
checks.unread = async (page) => {
  await round(page, ['1']);
  await page.click('Close and settle');
  await page.seen('Every winner pays this price');
  await page.seen('The sale owes the Launcher');
  const selector = encodeFunctionData({ abi: parseAbi(['function proceeds() view returns (uint256)']), functionName: 'proceeds' });
  await page.js(`{
    const real = window.fetch;
    window.__unread = 0;
    window.fetch = async (url, init) => {
      const body = String(init?.body);
      if (body.includes('${selector}')) {
        window.__unread++;
        const { id } = JSON.parse(body);
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32005, message: 'rate limit exceeded' } }), { headers: { 'content-type': 'application/json' } });
      }
      return real(url, init);
    };
  } true`);
  await page.waitFor(`window.__unread > 0`, 'the next poll', 20_000);
  await page.seen('Could not refresh.', 30_000);
  assert.equal(await page.js(`document.body.innerText.includes('The Launcher holds')`), false, 'an unread debt is shown as paid');
  await page.seen('The sale owes the Launcher');
};

// Vouchers unwrapped and then sent elsewhere were not redeemed: the page must not say they were.
// Last: it moves the chain 14 days on, which the checks that decrypt should not have to run after.
checks.gave = async (page) => {
  const launcher = await aborted(page);
  const client = createPublicClient({ chain: hardhat, transport: http(RPC) });
  const abi = parseAbi(['function voucher() view returns (address)', 'function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
  const voucher = await client.readContract({ address: launcher, abi, functionName: 'voucher' });
  const wallet = await page.js(`document.querySelector('.wallet button[title]').title`);
  const held = () => client.readContract({ address: voucher, abi, functionName: 'balanceOf', args: [wallet] });
  // Unwrap and receive go through; the approval is refused, so the plain vouchers stay in the wallet.
  await page.js('window.__rejectTx = 3');
  await page.click('Redeem vouchers for WBNB');
  assert.match(await page.idle(), /reject|declined|refused|cancel/i);
  const amount = await held();
  assert.ok(amount > 0n, 'no plain vouchers arrived');
  const data = encodeFunctionData({ abi, functionName: 'transfer', args: [accounts[7], amount] });
  await rpc(RPC, 'eth_sendTransaction', [{ from: wallet, to: voucher, data }]);
  assert.equal(await held(), 0n);
  await page.cdp('Page.reload');
  await sleep(500);
  await page.connect();
  await page.seen('No vouchers from this sale are left', 30_000);
  assert.equal(await page.js(`document.body.innerText.includes('were redeemed for WBNB')`), false, 'transferred vouchers are called redeemed');
};

// A closed round nobody certifies: after seven days the page voids it and each bid is refunded.
// After `gave`, as it moves the chain on again; it decrypts nothing.
checks.void = async (page) => {
  await round(page, ['1']);
  await page.seen('Certify the price');
  assert.equal(await disabled(page, 'Void this sale and open refunds'), true, 'voiding is offered inside the grace period');
  await later(7 * 86_400);
  await page.click('Void this sale and open refunds');
  await page.seen('Nothing was sold');
  await page.click('Claim my refund');
  await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'the refund');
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
let accounts;
try {
  // Anything already on these ports would be tested instead of this checkout.
  for (const url of [RPC, APP]) if (await fetch(url).then(() => true, () => false)) throw new Error(`${url} is already in use`);
  start(root, ['node_modules/hardhat/dist/src/cli.js', 'node', '--network', 'hardhatMainnet', '--port', '8545']);
  await up(() => rpc(RPC, 'eth_chainId'), 'the local chain');
  run('scripts/flap-local.mjs');
  run('scripts/deploy.mjs');
  start(new URL('web/', root), ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5199', '--strictPort'], { VITE_CHAIN: 'local' });
  await up(() => fetch(APP), 'the web server');
  accounts = await rpc(RPC, 'eth_accounts');
  // Twenty accounts are not enough for one each from 9 up: these three use low ones, which nothing else holds.
  const spare = { race: 1, unread: 2, balance: 3 };
  const rest = Object.keys(checks).filter((name) => !(name in spare));
  for (const [name, check] of Object.entries(checks)) {
    if (only.length && !only.includes(name)) continue;
    // A fresh browser and a fresh account for each check.
    const page = await open({ app: APP, rpcUrl: RPC, address: accounts[spare[name] ?? 9 + rest.indexOf(name)] });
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
