import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fewBidsLabel } from '../web/src/lib/page.js';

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
