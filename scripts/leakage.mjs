// How much do the three public numbers give away as the number of bids grows? Reproduces the table in
// docs/PRIVACY.md with the reference model in test/model.ts. Run: node scripts/leakage.mjs
import { clear } from '../test/model.ts';

const SEED = 20261223;
const TRIALS = 20_000;
const RUNGS = 8;
const LOTS = 1000n;
const ladder = Array.from({ length: RUNGS }, (_, i) => BigInt(i + 1));

// mulberry32: a small seeded generator, so every run prints the same numbers.
let state = SEED;
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const upTo = (n) => Math.floor(random() * n);
const pct = (x, of) => `${((100 * x) / of).toFixed(1)}%`;

console.log(`seed ${SEED}, ${TRIALS} sales per row, ${RUNGS} rungs, limits uniform over the rungs,`);
console.log('a full sale costs 1,000 to 8,000, budgets uniform from 1 to 16,000 / bids.\n');
console.log('| Bids | A public total is one bid\'s budget | Others pooling: budget of the last bid | ... and its exact limit |');
console.log('| --- | --- | --- | --- |');
for (const n of [1, 2, 3, 5, 10, 20]) {
  let single = 0;
  let budgetKnown = 0;
  let limitKnown = 0;
  let sold = 0;
  while (sold < TRIALS) {
    // Budgets shrink as bids grow, so that sales of every size clear at many different rungs.
    const scale = 16_000 / n;
    const bids = Array.from({ length: n }, () => ({ rung: upTo(RUNGS), budget: BigInt(1 + upTo(Math.ceil(scale))) }));
    const out = clear(ladder, LOTS, 1n, 0n, bids);
    if (!out.settled) continue;
    sold++;
    const { rung: k, demandAt, demandAbove } = out;
    const covered = demandAt >= LOTS * ladder[k];
    const top = k === RUNGS - 1;

    // Ground truth an outsider cannot see: does one of the two group totals hold exactly one bid?
    const atK = bids.filter((b) => b.rung === k).length;
    const aboveK = bids.filter((b) => b.rung > k).length;
    if (covered ? atK === 1 || aboveK === 1 : n === 1) single++;

    // Worst case: every other bidder shares their bid and subtracts it from the totals.
    const [victim, ...others] = bids;
    const sum = (from) => others.filter((b) => b.rung >= from).reduce((s, b) => s + b.budget, 0n);
    if (!covered) {
      // Only the total is real: `demandAbove` is zero by construction.
      budgetKnown++;
    } else if (demandAt - sum(k) > 0n) {
      budgetKnown++;
      // Above the top rung there is nothing, so a bid counted at the top is exactly there.
      if (top || demandAbove - sum(k + 1) === 0n) limitKnown++;
    }
  }
  console.log(`| ${n} | ${pct(single, sold)} | ${pct(budgetKnown, sold)} | ${pct(limitKnown, sold)} |`);
}
