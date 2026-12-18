import { useEffect, useState } from 'react';

import { deployment } from '../lib/chain.ts';
import { duration, errorText, tokensCompact, usd } from '../lib/format.ts';
import { listSales, Phase, supply, type Sale } from '../lib/sale.ts';
import { useNow } from './useNow.ts';

export function statusOf(sale: Sale, now: number): { text: string; tone: 'open' | 'wait' | 'done' } {
  if (sale.phase === Phase.Settled) return { text: `Cleared at ${usd(sale.certificate.price)}`, tone: 'done' };
  if (sale.phase === Phase.Failed) return { text: 'Not sold, refunds open', tone: 'done' };
  if (sale.phase === Phase.Clearing) return { text: 'Waiting for the certificate', tone: 'wait' };
  if (now < sale.opensAt) return { text: `Opens in ${duration(sale.opensAt - now)}`, tone: 'wait' };
  if (now < sale.closesAt) return { text: `${duration(sale.closesAt - now)} left`, tone: 'open' };
  return { text: 'Ready to close', tone: 'wait' };
}

export function Home() {
  const [sales, setSales] = useState<Sale[]>();
  const [error, setError] = useState('');
  const now = useNow();

  useEffect(() => {
    listSales().then(setSales, (e) => setError(errorText(e)));
  }, []);

  return (
    <>
      <section className="intro">
        <h1>Bid what it’s worth to you. Nobody sees it.</h1>
        <p>
          Sotto sells new tokens by sealed bid. Your price and budget are encrypted before they leave your browser and
          stay encrypted on chain. When the sale closes, everyone who wins pays the same price, and losing bids are
          never revealed.
        </p>
      </section>
      <section aria-labelledby="sales-title">
        <h2 id="sales-title">Sales</h2>
        {!deployment && <p className="empty">The contracts are not deployed on this network yet.</p>}
        {error && <p className="error">Could not load sales. {error}</p>}
        {deployment && !sales && !error && <p className="empty">Loading sales…</p>}
        {deployment && sales?.length === 0 && (
          <p className="empty">No sales yet. <a href="#/launch">Launch the first token</a>.</p>
        )}
        {sales && sales.length > 0 && (
          <ul className="sales">
            {sales.map((s) => {
              const status = statusOf(s, now);
              return (
                <li key={s.address}>
                  <a href={`#/sale/${s.address}`}>
                    <span className="sale-name"><b>{s.name}</b> <span className="mono">{s.symbol}</span></span>
                    <span>{tokensCompact(supply(s))} tokens</span>
                    <span>{usd(s.ladder[0]!)} to {usd(s.ladder.at(-1)!)} USDC per lot</span>
                    <span>{s.bidCount} sealed {s.bidCount === 1 ? 'bid' : 'bids'}</span>
                    <span className={`status ${status.tone}`}>{status.text}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
