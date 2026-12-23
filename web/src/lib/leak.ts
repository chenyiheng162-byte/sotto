// What a settled sale's public numbers give away to someone who holds no key.
// No runtime imports, so the test suite can load this file as it is.

export type Published = {
  bidCount: number;
  ladder: readonly bigint[];
  lots: bigint;
  certificate: { rung: number; demandAt: bigint; demandAbove: bigint };
};

export type Revealed =
  /** One bid: the totals are that bid. `limit` says how much is known about its highest price, `rung`. */
  | { kind: 'lone'; budget: bigint; limit: 'exact' | 'atLeast' | 'hidden'; rung: number }
  /** Demand never covered the supply: only the total of all budgets is known. */
  | { kind: 'undersold'; total: bigint }
  /** Two group totals. `above` is absent when the clearing price is the top of the ladder. */
  | { kind: 'groups'; atPrice: bigint; above?: bigint };

export function revealed({ bidCount, ladder, lots, certificate: c }: Published): Revealed {
  const covered = c.demandAt >= lots * ladder[c.rung]!;
  // The contract publishes zero as `demandAbove` when nothing is covered, so it says nothing there.
  if (bidCount === 1) {
    if (!covered) return { kind: 'lone', budget: c.demandAt, limit: 'hidden', rung: c.rung };
    return c.demandAbove > 0n
      ? { kind: 'lone', budget: c.demandAt, limit: 'atLeast', rung: c.rung + 1 }
      : { kind: 'lone', budget: c.demandAt, limit: 'exact', rung: c.rung };
  }
  if (!covered) return { kind: 'undersold', total: c.demandAt };
  const top = c.rung === ladder.length - 1;
  return { kind: 'groups', atPrice: c.demandAt - c.demandAbove, above: top ? undefined : c.demandAbove };
}
