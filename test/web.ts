import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decryptFailure, fewBidsLabel, isNodeFailure, isRelayerFailure, withNodeFallback } from '../web/src/lib/page.js';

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
