import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { revealed } from '../web/src/lib/leak.js';
import { clear, type ModelBid } from './model.js';

const ladder = [1n, 2n, 3n, 4n];
const lots = 100n;

function published(bids: ModelBid[]) {
  const out = clear(ladder, lots, 1n, 0n, bids);
  assert.ok(out.settled);
  const { rung, demandAt, demandAbove } = out;
  return revealed({ bidCount: bids.length, ladder, lots, certificate: { rung, demandAt, demandAbove } });
}

void describe('What the public numbers give away', () => {
  void it('gives away a lone bid: budget always, limit as far as the totals allow', () => {
    assert.deepEqual(published([{ rung: 2, budget: 640n }]), { kind: 'lone', budget: 640n, limit: 'exact', rung: 2 });
    // Covers the supply at rung 1 but not at rung 2, although the limit is higher.
    assert.deepEqual(published([{ rung: 3, budget: 250n }]), { kind: 'lone', budget: 250n, limit: 'atLeast', rung: 2 });
    assert.deepEqual(published([{ rung: 3, budget: 40n }]), { kind: 'lone', budget: 40n, limit: 'hidden', rung: 0 });
  });

  void it('knows that nobody bid higher only when the number above is really zero', () => {
    assert.deepEqual(
      published([{ rung: 1, budget: 150n }, { rung: 1, budget: 100n }]),
      { kind: 'groups', atPrice: 250n, above: 0n },
    );
    assert.deepEqual(
      published([{ rung: 1, budget: 150n }, { rung: 3, budget: 100n }]),
      { kind: 'groups', atPrice: 150n, above: 100n },
    );
    assert.deepEqual(
      published([{ rung: 3, budget: 500n }, { rung: 0, budget: 100n }]),
      { kind: 'groups', atPrice: 500n, above: undefined },
    );
  });

  void it('learns only the total when the sale does not sell out', () => {
    // Both limits are above the lowest price, yet `demandAbove` is published as zero.
    assert.deepEqual(published([{ rung: 3, budget: 30n }, { rung: 2, budget: 20n }]), { kind: 'undersold', total: 50n });
  });
});
