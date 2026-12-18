// Independent reference model of the sale, written from the rules in docs/, not from the Solidity.
export type ModelBid = { rung: number; budget: bigint };
export type Outcome = {
  settled: boolean;
  rung: number;
  price: bigint;
  demandAt: bigint;
  demandAbove: bigint;
  raised: bigint;
  fills: { spend: bigint; tokens: bigint; refund: bigint }[];
};

export function clear(
  ladder: bigint[],
  lots: bigint,
  lotUnits: bigint,
  minRaise: bigint,
  rawBids: ModelBid[],
): Outcome {
  const top = ladder.length - 1;
  const bids = rawBids.map((b) => ({ rung: Math.min(b.rung, top), budget: b.budget }));
  const demand = (from: number) => bids.filter((b) => b.rung >= from).reduce((s, b) => s + b.budget, 0n);
  let best = -1;
  for (let k = 0; k <= top; k++) if (demand(k) >= lots * ladder[k]!) best = k;
  const rung = Math.max(best, 0);
  const price = ladder[rung]!;
  const demandAt = demand(rung);
  const demandAbove = best < 0 ? 0n : demand(rung + 1);
  const raised = best < 0 ? demandAt : lots * price;
  if (raised === 0n || raised < minRaise) {
    const fills = bids.map((b) => ({ spend: 0n, tokens: 0n, refund: b.budget }));
    return { settled: false, rung, price, demandAt, demandAbove, raised: 0n, fills };
  }
  const fills = bids.map((b) => {
    let spend = 0n;
    if (best < 0) spend = b.budget;
    else if (b.rung > rung) spend = demandAbove > raised ? (b.budget * raised) / demandAbove : b.budget;
    else if (b.rung === rung && demandAbove < raised)
      spend = (b.budget * (raised - demandAbove)) / (demandAt - demandAbove);
    return { spend, tokens: (spend * lotUnits) / price, refund: b.budget - spend };
  });
  return { settled: true, rung, price, demandAt, demandAbove, raised, fills };
}
