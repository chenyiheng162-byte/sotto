import { useCallback, useEffect, useState } from 'react';

import { deployment, isLocal, txUrl } from '../lib/chain.ts';
import { duration, tokensCompact, usd } from '../lib/format.ts';
import { fewBidsLabel } from '../lib/page.ts';
import { listSales, Phase, supply, type Sale } from '../lib/sale.ts';
import { useNow } from './useNow.ts';

// Published next to the app, not part of this repository.
const DEMO = 'https://chenyiheng162-byte.github.io/sotto/demo.mp4';

export function statusOf(sale: Sale, now: number): { text: string; tone: 'open' | 'wait' | 'done' } {
  if (sale.phase === Phase.Settled) return { text: `Cleared at ${usd(sale.certificate.price)}`, tone: 'done' };
  if (sale.phase === Phase.Failed) return { text: 'Not sold, refunds open', tone: 'done' };
  if (sale.phase === Phase.Clearing) return { text: 'Price not certified yet', tone: 'wait' };
  if (now < sale.opensAt) return { text: `Opens in ${duration(sale.opensAt - now)}`, tone: 'wait' };
  if (now < sale.closesAt) return { text: `${duration(sale.closesAt - now)} left`, tone: 'open' };
  return { text: 'Ready to close', tone: 'wait' };
}

export function Home() {
  const [sales, setSales] = useState<Sale[]>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const now = useNow();
  const isOpen = (s: Sale) => statusOf(s, now).tone === 'open';
  // Open sales first; the factory already lists the rest newest first.
  const ordered = sales && [...sales].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
  const toTry = ordered?.filter(isOpen).sort((a, b) => b.closesAt - a.closesAt)[0];
  const toCheck = sales?.filter((s) => s.phase === Phase.Settled).sort((a, b) => b.bidCount - a.bidCount)[0];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSales(await listSales());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <>
      <section className="intro">
        <h1>Bid on new tokens. Your bid stays encrypted.</h1>
        <p>Sotto runs sealed-bid sales on {isLocal ? 'a local test chain' : 'BNB Chain testnet'}. Every winner pays the same price.</p>
        {!isLocal && <p><a className="cta" href="#/replay">Walk through a real sale, no wallet</a></p>}
        {!isLocal && <p className="try"><a href={DEMO}>Watch the demo (under 3 minutes, silent)</a></p>}
        <p>
          Your browser encrypts your price and budget. Both stay encrypted on chain. After closing, three numbers
          let anyone check the pricing rule. With few bidders, those numbers can reveal one bidder’s budget.
        </p>
        {(toTry || toCheck) && (
          <p className="try">
            <b>{isLocal ? 'Or try the local sales:' : 'Or try the live sales:'}</b>
            {toTry && <a href={`#/sale/${toTry.address}`}>encrypt a bid without sending it</a>}
            {toCheck && <a href={`#/sale/${toCheck.address}`}>check a finished sale</a>}
          </p>
        )}
        {!isLocal && (
          <p className="fine">
            Also run on BSC testnet with our own test accounts:{' '}
            <a href={txUrl('0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9')} target="_blank" rel="noreferrer">a sealed round that launched through Flap’s Portal</a>,
            priced in Flap’s test dollar, and{' '}
            <a href={txUrl('0x7dcbaf04944063030a63781df385fa42fd8e2d8b916d77898783875e79bdfa16')} target="_blank" rel="noreferrer">an OpenFour launch that migrated to PancakeSwap</a>,
            on our own copy of OpenFour, which is not registered with them.
          </p>
        )}
      </section>
      <section aria-labelledby="sales-title">
        <h2 id="sales-title">Sales</h2>
        <p>
          Test sales. Most of the bids come from our own test wallets. Showing the latest 12 sales. Sales with fewer
          than 10 bids are marked: with so few, the totals published after closing can reveal one bidder’s budget.
        </p>
        {sales?.some((s) => s.phase === Phase.Clearing) && (
          <p className="fine">
            “Price not certified yet” means that bidding has ended. Once Zama’s testnet has decrypted the three numbers,
            anyone can finish that step on the sale’s page.
          </p>
        )}
        {!deployment && <p className="empty">The contracts are not deployed on this network yet.</p>}
        {failed && (
          <>
            <p className="error" role="status">
              Could not load sales. Check your connection and retry.
              {!isLocal && <> You can still <a href="#/replay">walk through a recorded sale</a> without a wallet.</>}
            </p>
            <p><button className="secondary" onClick={() => void load()} disabled={loading}>{loading ? 'Retrying…' : 'Retry'}</button></p>
          </>
        )}
        {deployment && !sales && !failed && <p className="empty">Loading sales…</p>}
        {deployment && sales?.length === 0 && (
          <p className="empty">No sales yet. <a href="#/launch">Launch the first token</a>.</p>
        )}
        {ordered && ordered.length > 0 && (
          <ul className="sales">
            {ordered.map((s) => {
              const status = statusOf(s, now);
              return (
                <li key={s.address}>
                  <a href={`#/sale/${s.address}`}>
                    <span className="sale-name"><b>{s.name}</b> <span className="mono">{s.symbol}</span></span>
                    <span>{tokensCompact(supply(s))} tokens</span>
                    <span>{usd(s.ladder[0]!)} to {usd(s.ladder.at(-1)!)} USDC per lot</span>
                    <span>
                      {s.phase === Phase.Settled && s.bidCount === 1
                        ? '1 bid, not private'
                        : `${s.bidCount} sealed ${s.bidCount === 1 ? 'bid' : 'bids'}`}
                      {fewBidsLabel(s.bidCount, s.phase === Phase.Settled) && !(s.phase === Phase.Settled && s.bidCount === 1) && (
                        <span className="risk">{fewBidsLabel(s.bidCount, s.phase === Phase.Settled)}</span>
                      )}
                    </span>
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
