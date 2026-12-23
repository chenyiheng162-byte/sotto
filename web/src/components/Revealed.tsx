import { usd } from '../lib/format.ts';
import { revealed } from '../lib/leak.ts';
import type { Sale } from '../lib/sale.ts';

/** Says plainly what the certificate of this particular sale tells an outsider. */
export function Revealed({ sale }: { sale: Sale }) {
  const out = revealed(sale);
  const price = (rung: number) => usd(sale.ladder[rung]!);
  const cleared = price(sale.certificate.rung);

  return (
    <section className="panel" aria-labelledby="revealed-title">
      <h2 id="revealed-title">What this sale revealed</h2>
      {out.kind === 'lone' ? (
        <p>
          <b>This bid is not private.</b> It was the only one, so the public totals are its own. Anyone can tell that its
          budget was {usd(out.budget)} USDC
          {out.limit === 'exact' && <> and its limit price was {price(out.rung)}</>}
          {out.limit === 'atLeast' && <> and its limit price was {price(out.rung)} or higher</>}
          {out.limit === 'hidden' && <>. Its limit price stays hidden</>}.
        </p>
      ) : (
        <>
          <ul>
            {out.kind === 'undersold' ? (
              <li>All bids add up to {usd(out.total)} USDC. Their limit prices stay hidden.</li>
            ) : (
              <>
                <li>
                  {out.atPrice === 0n
                    ? <>Nobody set a limit of exactly {cleared}.</>
                    : <>Bids with a limit of exactly {cleared} add up to {usd(out.atPrice)} USDC.</>}
                </li>
                {out.above !== undefined && (
                  <li>
                    {out.above === 0n
                      ? <>Nobody bid above the clearing price.</>
                      : <>Bids with a limit above {cleared} add up to {usd(out.above)} USDC.</>}
                  </li>
                )}
                {sale.certificate.rung > 0 && <li>For bids below {cleared}, nothing is published, not even a total.</li>}
              </>
            )}
          </ul>
          <p className="fine">
            The totals don’t say how many bids are in each group. If a group holds only one bid, that total is its budget,
            and bidders who pool what they know can learn more about the rest.
          </p>
        </>
      )}
      <p className="fine">Who placed a bid, and when, is always public.</p>
    </section>
  );
}
