import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { clear } from './model.js';
import { abortReady, budgetProblem, decryptFailure, fewBidsLabel, graceEnds, isNodeFailure, isRelayerFailure, LAUNCH_GRACE_SECONDS, SETTLE_GRACE_SECONDS, raiseProblem, routeOf, shieldSteps, utcTime, voidReady, withNodeFallback } from '../web/src/lib/page.js';

void describe('The few-bids warning on the home page', () => {
  void it('marks every sale with fewer than ten bids, and only those', () => {
    assert.match(fewBidsLabel(0, false)!, /not be private/);
    assert.equal(fewBidsLabel(1, true), 'not private');
    assert.match(fewBidsLabel(1, false)!, /not private/);
    assert.match(fewBidsLabel(5, true)!, /few bids/);
    assert.match(fewBidsLabel(9, false)!, /few bids/);
    assert.equal(fewBidsLabel(10, true), undefined);
    assert.equal(fewBidsLabel(25, false), undefined);
  });
});

void describe('The raise range on the launch page', () => {
  void it('says an unreadable amount is unreadable, not that the numbers are in the wrong order', () => {
    // The page reads "1,5" or "abc" as undefined.
    for (const [low, high, min] of [[undefined, 800n, 0n], [100n, undefined, 0n], [100n, 800n, undefined]] as const) {
      assert.match(raiseProblem(low, high, min)!, /^Enter raise amounts/);
    }
  });
  void it('still refuses a range the wrong way round, a zero floor and a minimum above the top', () => {
    assert.match(raiseProblem(800n, 100n, 0n)!, /above the lowest/);
    assert.match(raiseProblem(100n, 100n, 0n)!, /above the lowest/);
    assert.match(raiseProblem(0n, 800n, 0n)!, /above the lowest/);
    assert.match(raiseProblem(100n, 800n, 801n)!, /minimum raise/);
    assert.equal(raiseProblem(100n, 800n, 0n), undefined);
    assert.equal(raiseProblem(100n, 800n, 800n), undefined);
  });
});

void describe('Telling a dead node from a dead relayer', () => {
  const relayer = Object.assign(new Error('request failed'), { name: 'RelayerRequestFailedError' });
  const node = new Error('HTTP request failed. Status: 503');
  const wrapped = new Error('decryption failed', { cause: node });

  void it('classifies SDK and transport errors', () => {
    assert.equal(isRelayerFailure(relayer), true);
    assert.equal(isNodeFailure(relayer), false);
    assert.equal(isNodeFailure(node), true);
    assert.equal(isNodeFailure(wrapped), true);
    assert.equal(isNodeFailure(new Error('You declined the request')), false);
  });

  void it('blames the node when it does not answer either, and the relayer when it does', () => {
    assert.equal(decryptFailure(new Error('no decryption'), false), 'node');
    assert.equal(decryptFailure(new Error('no decryption'), true), 'relayer');
    assert.equal(decryptFailure(relayer, false), 'relayer');
    assert.equal(decryptFailure(node, true), 'node');
  });

  void it('retries encryption on the next node only for node failures', async () => {
    const tried: string[] = [];
    const out = await withNodeFallback([
      async () => { tried.push('first'); throw node; },
      async () => { tried.push('backup'); return 'sealed'; },
    ]);
    assert.equal(out, 'sealed');
    assert.deepEqual(tried, ['first', 'backup']);
    await assert.rejects(withNodeFallback([
      async () => { throw relayer; },
      async () => 'never',
    ]), /request failed/);
    await assert.rejects(withNodeFallback([
      async () => { throw node; },
      async () => { throw node; },
    ]), /503/);
  });
});

const page = (name: string) => readFileSync(new URL(`../web/src/components/${name}`, import.meta.url), 'utf8');

void describe('When the node does not answer', () => {
  void it('the home and Flap lists offer a retry, and the Flap list says what it shows', () => {
    assert.match(page('Home.tsx'), /'Retry'/);
    assert.match(page('Flap.tsx'), /'Retry'/);
    assert.match(page('Flap.tsx'), /Only the recorded launch is listed here/);
    assert.match(page('Home.tsx'), /Showing the latest 12 sales/);
  });

  void it('keeps the no-wallet replay available when the sales list fails', () => {
    const home = page('Home.tsx');
    const error = home.slice(home.indexOf('Could not load sales.'), home.indexOf('Retrying…'));
    assert.ok(error.includes('href="#/replay"'), 'a failed list should lead to the recorded sale');
    assert.ok(!error.includes('{error}'), 'the raw node error should stay off the page');
  });

  void it('a sale or launch that cannot load keeps its heading, a way back and the retry note', () => {
    const sale = page('SalePage.tsx');
    assert.match(sale, /<h1>This sale<\/h1>/);
    assert.match(sale, />All sales</);
    assert.match(sale, /retries every 12 seconds/);
    const flap = page('Flap.tsx');
    assert.match(flap, /<h1>This launch<\/h1>/);
    assert.match(flap, />Flap launches</);
    assert.match(flap, /retries on its own/);
  });
});

void describe('Retrying and stale results', () => {
  void it('says why a budget cannot be used', () => {
    assert.equal(budgetProblem('250', 250_000_000n), undefined);
    assert.equal(budgetProblem('', undefined), undefined);
    assert.match(budgetProblem('1,5', undefined)!, /Enter an amount/);
    assert.match(budgetProblem('0', 0n)!, /Enter an amount/);
  });

  void it('explains invalid BNB bids and avoids promising a minimum fill', () => {
    assert.match(budgetProblem('0', 0n, 'BNB')!, /0\.0015/);
    assert.match(budgetProblem('1,5', undefined, 'BNB')!, /Enter an amount/);
    assert.equal(budgetProblem('0.0015', 1500n, 'BNB'), undefined);
    const offer = { rung: 1, budget: 200n };
    const sale = clear([1n, 2n], 100n, 1n, 0n, [offer, offer]);
    assert.equal(offer.budget / sale.price, 100n);
    assert.deepEqual(sale.fills[0], { spend: 100n, tokens: 50n, refund: 100n });
    const bid = page('BidPanel.tsx');
    assert.ok(!bid.includes('or more.'), 'an oversubscribed round may give a bidder less');
    assert.ok(bid.includes('partial') && bid.includes('no tokens'));
  });

  void it('skips shield steps an earlier attempt already did', () => {
    assert.deepEqual(shieldSteps(0n, 0n, 1000n), ['mint', 'approve', 'wrap']);
    assert.deepEqual(shieldSteps(1000n, 0n, 1000n), ['approve', 'wrap']);
    assert.deepEqual(shieldSteps(1000n, 1000n, 1000n), ['wrap']);
    assert.deepEqual(shieldSteps(500n, 1000n, 1000n), ['mint', 'approve', 'wrap']);
  });

  void it('clears the encrypt-only result when the inputs change, and refreshes after a claim either way', () => {
    const encrypt = page('TryEncrypt.tsx');
    assert.match(encrypt, /setResult\(undefined\)/);
    assert.match(encrypt, /budgetProblem/);
    assert.doesNotMatch(page('MyBids.tsx'), /if \(ok\) onDone\(\)/);
  });
});

void describe('Refund buttons', () => {
  const closesAt = 1_800_000_000;
  void it('open only after the contract grace periods', () => {
    assert.equal(voidReady(closesAt, closesAt + SETTLE_GRACE_SECONDS - 1), false);
    assert.equal(voidReady(closesAt, closesAt + SETTLE_GRACE_SECONDS), true);
    assert.equal(abortReady(closesAt, closesAt + LAUNCH_GRACE_SECONDS - 1), false);
    assert.equal(abortReady(closesAt, closesAt + LAUNCH_GRACE_SECONDS), true);
    assert.match(graceEnds(closesAt, SETTLE_GRACE_SECONDS), /^\d{4}-\d{2}-\d{2}$/);
  });

  void it('are on the sale and Flap pages, with the leftover cWBNB unwrap', () => {
    assert.match(page('SalePage.tsx'), /Void the sale and refund everyone/);
    const flap = page('Flap.tsx');
    assert.match(flap, /Abort the launch and open refunds/);
    assert.match(flap, /Void this sale and open refunds/);
    assert.match(flap, /Unwrap leftover confidential WBNB/);
    assert.match(flap, /Refunds are open/);
    assert.doesNotMatch(flap, /no button for that/);
  });
});

void describe('Small page fixes', () => {
  void it('routes bad links to a missing page, not home', () => {
    const address = '0x000000000000000000000000000000000000dEaD';
    assert.equal(routeOf(['']), 'home');
    assert.equal(routeOf(['sale', address]), 'sale');
    assert.equal(routeOf(['sale', 'notanaddress']), 'missing');
    assert.equal(routeOf(['flap']), 'flap');
    assert.equal(routeOf(['flap', address]), 'flap-launch');
    assert.equal(routeOf(['flap', 'notanaddress']), 'missing');
    assert.equal(routeOf(['nonsense']), 'missing');
    assert.equal(routeOf(['launch']), 'launch');
  });

  void it('prints check times in UTC', () => {
    assert.equal(utcTime(new Date('2026-12-26T07:51:00Z')), '07:51:00 UTC');
    assert.match(page('Access.tsx'), /Checked at \{read\.at\}/);
  });

  void it('warns about issuer self-bidding on the launch page and keeps copy honest', () => {
    assert.match(page('Launch.tsx'), /bid on their own sale from other wallets/);
    assert.match(page('Launch.tsx'), /no allowlist/);
    assert.match(page('BidPanel.tsx'), /1-hour sale/);
    assert.doesNotMatch(page('BidPanel.tsx'), /10-minute/);
  });
});
