import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { erc20Abi, type Address } from 'viem';

import { saleAbi } from '../lib/abi.ts';
import { publicClient } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { duration, errorText, short, tokens, usd } from '../lib/format.ts';
import { loadSale, myBids, Phase, SETTLE_GRACE, supply, type MyBid, type Sale } from '../lib/sale.ts';
import { whenReady, write } from '../lib/tx.ts';
import type { Connected } from '../lib/wallet.ts';
import { Access } from './Access.tsx';
import { Audit } from './Audit.tsx';
import { BidPanel } from './BidPanel.tsx';
import { ChainView } from './ChainView.tsx';
import { Ladder } from './Ladder.tsx';
import { MyBids } from './MyBids.tsx';
import { Revealed } from './Revealed.tsx';
import { SharedBids } from './SharedBids.tsx';
import { TaskView } from './TaskView.tsx';
import { useNow } from './useNow.ts';
import { useTask } from './useTask.ts';

type Props = { address: Address; wallet?: Connected; connect: () => void };

export function SalePage({ address, wallet, connect }: Props) {
  const [sale, setSale] = useState<Sale>();
  // Kept with their owner, so a wallet change never shows the previous wallet's bids.
  const [mine, setMine] = useState<{ owner?: Address; bids: MyBid[] }>({ bids: [] });
  const [error, setError] = useState('');
  const [rung, setRung] = useState<number>();
  // Goes up when somebody may have been let in: a grant changes nothing else that this page watches.
  const [access, reread] = useReducer((n: number) => n + 1, 0);
  const now = useNow();

  // A slow poll can answer after a newer one. It must not bring back what has since changed, such as a claimed bid.
  const asked = useRef(0);
  const shown = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const [s, b] = await Promise.all([loadSale(address), wallet ? myBids(address, wallet.address) : []]);
      if (turn < shown.current) return;
      shown.current = turn;
      setSale(s);
      setMine({ owner: wallet?.address, bids: b });
      setError('');
    } catch (e) {
      if (turn >= shown.current) setError(errorText(e));
    }
  }, [address, wallet]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 12_000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!sale) {
    return (
      <section className="sale-head">
        <p className="back"><a href="#/">All sales</a></p>
        <h1>This sale</h1>
        {error ? (
          <>
            <p className="error">Could not load this sale. {error}</p>
            <p className="fine">This page retries every 12 seconds on its own.</p>
            <p><button className="secondary" onClick={() => void refresh()}>Retry now</button></p>
          </>
        ) : (
          <p className="empty">Loading sale…</p>
        )}
      </section>
    );
  }

  const open = sale.phase === Phase.Bidding && now >= sale.opensAt && now < sale.closesAt;
  const picked = rung ?? Math.floor(sale.ladder.length / 2);

  return (
    <>
      <section className="sale-head">
        <p className="back"><a href="#/">All sales</a></p>
        <h1>{sale.name} <span className="mono">{sale.symbol}</span></h1>
        <dl className="facts">
          <div><dt>On sale</dt><dd>{tokens(supply(sale))} tokens</dd></div>
          <div><dt>Sold as</dt><dd>{sale.lots.toLocaleString('en-US')} lots of {tokens(sale.lotUnits)}</dd></div>
          <div><dt>Minimum raise</dt><dd>{sale.minRaise ? `${usd(sale.minRaise)} USDC` : 'None'}</dd></div>
          <div><dt>Sealed bids</dt><dd>{sale.bidCount}</dd></div>
          <div><dt>Issuer</dt><dd className="mono">{short(sale.issuer)}</dd></div>
        </dl>
      </section>
      {error && <p className="error">Could not refresh. {error}</p>}
      <Status sale={sale} now={now} />
      <div className="columns">
        <Ladder sale={sale} picked={open ? picked : undefined} onPick={open ? setRung : undefined} />
        <div className="side">
          {open && <BidPanel key={wallet?.address} sale={sale} rung={picked} wallet={wallet} connect={connect} onDone={refresh} />}
          {!open && sale.phase === Phase.Bidding && now < sale.opensAt && (
            <section className="panel"><h2>Not open yet</h2><p>Bidding opens in {duration(sale.opensAt - now)}.</p></section>
          )}
          {((sale.phase === Phase.Bidding && now >= sale.closesAt) || sale.phase === Phase.Clearing) && (
            <Settle sale={sale} now={now} wallet={wallet} connect={connect} onDone={refresh} />
          )}
          {sale.phase === Phase.Settled && <Audit sale={sale} />}
          {sale.phase === Phase.Settled && <Revealed sale={sale} />}
          {sale.phase === Phase.Failed && <Failed sale={sale} wallet={wallet} onDone={refresh} />}
        </div>
      </div>
      {wallet && mine.owner === wallet.address && <MyBids key={wallet.address} sale={sale} bids={mine.bids} wallet={wallet} onDone={refresh} onShared={reread} />}
      {wallet && <SharedBids key={`shared-${wallet.address}`} sale={sale} wallet={wallet} version={access} />}
      <ChainView sale={sale} />
      <Access sale={sale} version={access} onReread={reread} />
    </>
  );
}

function Status({ sale, now }: { sale: Sale; now: number }) {
  const c = sale.certificate;
  if (sale.phase === Phase.Settled) {
    const all = c.soldUnits === supply(sale);
    return (
      <p className="banner done">
        <b>{usd(c.price)} USDC per lot.</b>{' '}
        {all ? 'Everything sold' : `${tokens(c.soldUnits)} tokens sold`} for {usd(c.raised)} USDC. Every winner pays this price.
      </p>
    );
  }
  if (sale.phase === Phase.Failed) return null;
  if (now < sale.opensAt) return null;
  if (now < sale.closesAt) {
    return <p className="banner open"><b className="mono">{duration(sale.closesAt - now)}</b> left to bid. Bidding late or early makes no difference: nobody can see the book.</p>;
  }
  return <p className="banner wait"><b>Bidding is over.</b> {sale.bidCount === 0 ? 'Nobody bid.' : 'The price still has to be certified.'}</p>;
}

function Settle({ sale, now, wallet, connect, onDone }: { sale: Sale; now: number; wallet?: Connected; connect: () => void; onDone: () => void }) {
  const { task, run, running } = useTask();
  const at = { address: sale.address, abi: saleAbi } as const;

  const settle = async () => {
    if (!wallet) return connect();
    let certificate: { values: bigint[]; proof: `0x${string}` };
    await run('settle', [
      ...(sale.phase === Phase.Bidding
        ? [['Find the clearing price under encryption', () => write(wallet, { ...at, functionName: 'close' })] as [string, () => Promise<`0x${string}`>]]
        : []),
      ...(sale.bidCount === 0 ? [] : [
        ['Get the three signed numbers', async () => {
          const handles = await publicClient.readContract({ ...at, functionName: 'certificateHandles' });
          const fhe = await fheFor(wallet.client);
          certificate = await whenReady(() => fhe.decryptPublic([...handles]));
        }],
        ['Settle the sale with them', () => {
          const [rung, demandAt, above] = certificate.values;
          return write(wallet, { ...at, functionName: 'finalize', args: [Number(rung), demandAt!, above!, certificate.proof] });
        }],
      ] as [string, () => Promise<`0x${string}` | void>][]),
    ]);
    onDone();
  };

  // The way out when no price can be certified, for example when the decryption never arrives.
  const voidStale = async () => {
    if (!wallet) return connect();
    await run('void', [['Void the sale and open full refunds', () => write(wallet, { ...at, functionName: 'voidStale' })]]);
    onDone();
  };
  const empty = sale.bidCount === 0;

  return (
    <section className="panel" aria-labelledby="settle-title">
      <h2 id="settle-title">{empty ? 'Close the sale' : 'Certify the price'}</h2>
      <p>
        {empty
          ? 'Anyone can do this. With no bids there is no price to find: closing ends the sale and nothing is sold.'
          : 'Anyone can do this. The contract finds the clearing price while every bid is still encrypted, then only three numbers are decrypted.'}
      </p>
      <button onClick={settle} disabled={running}>
        {!wallet ? 'Connect wallet' : running ? 'Working…' : empty ? 'Close this sale' : 'Settle this sale'}
      </button>
      {!empty && now >= sale.closesAt + SETTLE_GRACE && (
        <>
          <p className="fine">
            More than 7 days have passed since bidding closed. If settling does not work, anyone can void the sale instead,
            and every bidder gets a full refund. This cannot be undone.
          </p>
          <button className="secondary" onClick={voidStale} disabled={running}>Void the sale and refund everyone</button>
        </>
      )}
      <TaskView task={task} />
    </section>
  );
}

function Failed({ sale, wallet, onDone }: { sale: Sale; wallet?: Connected; onDone: () => void }) {
  const { task, run, running } = useTask();
  // Tokens on sale that the contract still holds. Unknown until read, so no button is offered before that.
  const [held, setHeld] = useState<bigint>();
  useEffect(() => {
    publicClient.readContract({ address: sale.token, abi: erc20Abi, functionName: 'balanceOf', args: [sale.address] })
      .then(setHeld, (e) => console.warn('Could not read the unsold tokens:', e));
  }, [sale]);
  const reclaim = async () => {
    const ok = await run('reclaim', [['Return the tokens to the issuer', () =>
      write(wallet!, { address: sale.address, abi: saleAbi, functionName: 'reclaimSupply' })]]);
    if (ok) onDone();
  };
  return (
    <section className="panel">
      <h2>Nothing was sold</h2>
      <p>The sale did not reach its minimum, or it was voided. Every bidder can claim a full refund.</p>
      <p className="fine">
        Closing a sale publishes its demand total even when nothing sells. With only one bid, that total is its budget.
      </p>
      {held === 0n && <p className="fine">The tokens that were on sale have been returned to the issuer.</p>}
      {!!held && wallet?.address.toLowerCase() === sale.issuer.toLowerCase() && (
        <button className="secondary" onClick={reclaim} disabled={running}>Take back my tokens</button>
      )}
      <TaskView task={task} />
    </section>
  );
}
