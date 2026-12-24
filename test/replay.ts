import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { auditChecks, part, withTimeout } from '../web/src/lib/audit.js';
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

void describe('The checks a visitor can run', () => {
  const c = replay.certificate;
  const sale = {
    ladder: replay.ladder.map(BigInt),
    lots: BigInt(replay.lots),
    certificate: {
      rung: c.rung, price: BigInt(c.price), demandAt: BigInt(c.demandAt), demandAbove: BigInt(c.demandAbove),
      raised: BigInt(c.raised), soldUnits: 0n,
    },
  };
  const values = [BigInt(c.rung), sale.certificate.demandAt, sale.certificate.demandAbove];
  const closed = Array<boolean>(2 * replay.ladder.length).fill(false);
  const shown = { rung: c.rung, demandAt: sale.certificate.demandAt, demandAbove: sale.certificate.demandAbove };

  void it('are five, and all pass for the recorded sale', () => {
    const out = auditChecks(sale, values, closed, shown);
    assert.equal(out.length, 5);
    assert.ok(out.every((x) => x.ok));
  });

  void it('fail when the decryption, the figures on the page or the curve’s access list disagree', () => {
    assert.equal(auditChecks(sale, [values[0]!, values[1]! + 1n, values[2]!], closed, shown)[0]!.ok, false);
    assert.equal(auditChecks(sale, values, closed, { ...shown, demandAbove: 0n })[0]!.ok, false);
    assert.equal(auditChecks(sale, values, closed.map((_, i) => i === 3), shown)[4]!.ok, false);
  });

  void it('give no result for missing data', () => {
    assert.throws(() => auditChecks(sale, [], closed));
    assert.throws(() => auditChecks(sale, values, []));
  });

  void it('give up on a node that never answers, and say who it was', async () => {
    await assert.rejects(part('The node is silent', () => new Promise(() => {}), 20), /^Error: The node is silent \(No answer within/);
    await assert.rejects(withTimeout(new Promise(() => {}), 20), /No answer within/);
    assert.equal(await withTimeout(Promise.resolve(7), 1000), 7);
  });
});
