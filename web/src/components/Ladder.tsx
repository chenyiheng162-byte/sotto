import type { CSSProperties } from 'react';

import { usd } from '../lib/format.ts';
import { Phase, target, type Sale } from '../lib/sale.ts';

type Props = { sale: Sale; picked?: number; onPick?: (rung: number) => void; unit?: string };

/**
 * The public price ladder. While bids are sealed every rung is the same redacted strip, because the
 * page has nothing else to show. After settlement only the certified rungs get a real bar.
 */
export function Ladder({ sale, picked, onPick, unit = 'USDC' }: Props) {
  const c = sale.certificate;
  const settled = sale.phase === Phase.Settled;
  const covered = settled && c.demandAt >= target(sale, c.rung);
  const scale = [c.demandAt, ...sale.ladder.map((_, k) => target(sale, k))].reduce((a, b) => (b > a ? b : a), 1n);
  const pct = (v: bigint) => `${Number((v * 1000n) / scale) / 10}%`;

  // Testnet rounds have prices as small as 0.000001, which need a wider column.
  const chars = Math.max(...sale.ladder.map((p) => usd(p).length));

  const rows = sale.ladder.map((price, k) => {
    const need = target(sale, k);
    let known: bigint | undefined;
    if (settled && k === c.rung) known = c.demandAt;
    if (covered && k === c.rung + 1) known = c.demandAbove;
    const clears = settled && k === c.rung;
    const label = known !== undefined ? `${usd(known)} ${unit} bid at this price or higher` : 'Sealed';
    const inner = (
      <>
        <span className="price mono">{usd(price)}</span>
        <span className="track">
          {known !== undefined ? (
            <span className={clears ? 'bar clears' : 'bar'} style={{ '--w': pct(known) } as CSSProperties} />
          ) : (
            <span className="sealed" />
          )}
          <span className="need" style={{ '--x': pct(need) } as CSSProperties} />
        </span>
        <span className="note">{known !== undefined ? usd(known) : 'sealed'}</span>
      </>
    );
    const dim = picked !== undefined && k > picked;
    const className = `rung${clears ? ' is-clearing' : ''}${picked === k ? ' is-picked' : ''}${dim ? ' is-above' : ''}`;
    return (
      <li key={k} className={className}>
        {onPick ? (
          <button type="button" aria-pressed={picked === k} aria-label={`Limit price ${usd(price)} ${unit} per lot`} onClick={() => onPick(k)}>
            {inner}
          </button>
        ) : (
          <div aria-label={`${usd(price)} ${unit} per lot. ${label}`}>{inner}</div>
        )}
      </li>
    );
  });

  return (
    <figure className="ladder" style={{ '--chars': chars } as CSSProperties}>
      <div className="ladder-head" aria-hidden="true">
        <span>Price</span><span>Demand at this price or higher</span><span>{unit}</span>
      </div>
      <ol>{rows.reverse()}</ol>
      <figcaption>
        <span className="key-need" /> Demand needed to sell every token at that price. Prices are in {unit} per lot.
      </figcaption>
    </figure>
  );
}
