import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { revealed } from '../web/src/lib/leak.js';

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const replay = json('../web/src/replay.json');
const evidence = json(`../docs/evidence/${replay.sale}.json`);
const step = (label: string) => evidence.steps.find((s: { label: string }) => s.label === label).tx.split('/tx/')[1];
const units = (v: string) => BigInt(Math.round(Number(v) * 1e6));

void describe('The replay page data', () => {
  void it('links the transactions of the recorded sale', () => {
    assert.equal(replay.sale, evidence.sale);
    assert.equal(replay.bids.length, Object.keys(evidence.results).length);
    assert.equal(replay.open.tx, step('open sale'));
    assert.equal(replay.close.tx, step('close'));
    assert.equal(replay.finalize.tx, step('finalize'));
    for (const b of replay.bids) {
      assert.equal(b.shield, step(`${b.name}: shield 1000`));
      assert.equal(b.sealed.tx, step(`${b.name}: sealed bid`));
      assert.equal(b.claim.tx, step(`${b.name}: claim`));
    }
  });

  void it('shows only handles for what was encrypted', () => {
    const handles = replay.bids.flatMap((b: any) => [b.sealed.rung, b.sealed.budget, b.claim.spend, b.claim.tokens]);
    for (const h of handles) assert.match(h, /^0x[0-9a-f]{64}$/);
    assert.equal(new Set(handles).size, handles.length);
  });

  void it('agrees with the certificate and the results published afterwards', () => {
    const c = replay.certificate;
    assert.equal(c.rung, evidence.certificate.rung);
    assert.equal(BigInt(c.demandAt), units(evidence.certificate.demandAt));
    assert.equal(BigInt(c.demandAbove), units(evidence.certificate.demandAbove));
    let at = 0n;
    let above = 0n;
    for (const b of replay.bids) {
      assert.deepEqual(b.published, { rung: b.published.rung, ...evidence.results[b.name] });
      if (b.published.rung >= c.rung) at += units(b.published.budget);
      if (b.published.rung > c.rung) above += units(b.published.budget);
    }
    assert.equal(at, BigInt(c.demandAt));
    assert.equal(above, BigInt(c.demandAbove));
    // The page's reason for the price: this rung sells every lot, the next one would not.
    const need = (rung: number) => BigInt(replay.lots) * BigInt(replay.ladder[rung]);
    assert.ok(at >= need(c.rung));
    assert.ok(above < need(c.rung + 1));
    assert.equal(BigInt(c.raised), need(c.rung));
    assert.deepEqual(
      revealed({
        bidCount: replay.bids.length, ladder: replay.ladder.map(BigInt), lots: BigInt(replay.lots),
        certificate: { rung: c.rung, demandAt: BigInt(c.demandAt), demandAbove: BigInt(c.demandAbove) },
      }),
      { kind: 'groups', atPrice: at - above, above },
    );
  });
});
