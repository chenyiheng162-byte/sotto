import { useEffect, useState } from 'react';
import { isAddress, zeroHash, type Address, type Hex } from 'viem';

import { saleAbi, wrapperAbi } from '../lib/abi.ts';
import { publicClient } from '../lib/chain.ts';
import { isSet, Phase, type MyBid, type Sale } from '../lib/sale.ts';
import { write } from '../lib/tx.ts';
import { finishUnwrap, hasLeftover, rememberEmptied, requestUnwrap } from '../lib/unwrap.ts';
import type { Connected } from '../lib/wallet.ts';
import { BidTable, useReveal } from './BidTable.tsx';
import { TaskView } from './TaskView.tsx';
import { useTask } from './useTask.ts';

type Props = { sale: Sale; bids: MyBid[]; wallet: Connected; onDone: () => void; onShared: () => void };

export function MyBids({ sale, bids, wallet, onDone, onShared }: Props) {
  const { clear, reading, error, reveal, hidden } = useReveal(sale, bids, wallet);
  const [viewer, setViewer] = useState('');
  const { task, run, running } = useTask();
  // The sale and wallet that have private tokens to unwrap. The balance is encrypted, so an emptied one is known only from
  // what this browser remembers of the unwrap that emptied it.
  const [unwrappable, setUnwrappable] = useState('');
  const holder = `${sale.address}:${wallet.address}`;
  const over = sale.phase === Phase.Settled || sale.phase === Phase.Failed;
  const unclaimed = bids.filter((b) => !b.claimed);
  const claimed = sale.phase === Phase.Settled && bids.length > 0 && unclaimed.length === 0;
  useEffect(() => {
    if (!claimed) return;
    let current = true;
    hasLeftover(sale.confidentialToken, wallet.address).then(
      (left) => { if (current) setUnwrappable(left ? holder : ''); },
      // Not knowing must not take the button away.
      () => { if (current) setUnwrappable(holder); },
    );
    return () => { current = false; };
  }, [claimed, sale.confidentialToken, wallet.address, holder]);
  if (bids.length === 0) return null;

  const claim = async () => {
    await run('claim', unclaimed.map((b) => [
      `Claim bid ${Number(b.id) + 1}`,
      () => write(wallet, { address: sale.address, abi: saleAbi, functionName: 'claim', args: [b.id] }),
    ]));
    // Also after an error: the bids before it were claimed, and must not be offered again.
    onDone();
  };

  const unwrap = async () => {
    const token = { address: sale.confidentialToken, abi: wrapperAbi } as const;
    let request: Hex = zeroHash;
    const ok = await run('unwrap', [
      ['Request the public tokens', async () => {
        const { id, tx } = await requestUnwrap(token.address, wallet.address, sale.closesAt, async () => {
          const balance = await publicClient.readContract({ ...token, functionName: 'confidentialBalanceOf', args: [wallet.address] });
          if (!isSet(balance)) throw new Error(`You have no private ${sale.symbol} to unwrap.`);
          return write(wallet, { ...token, functionName: 'unwrap', args: [wallet.address, wallet.address, balance] });
        });
        request = id;
        // Only a request sent just now took the whole balance; an older one may have left something behind.
        if (tx) await rememberEmptied(token.address, wallet.address, id);
        return tx;
      }],
      [`Receive ${sale.symbol}`, () => finishUnwrap(wallet, token.address, wallet.address, request)],
    ]);
    if (ok) setUnwrappable('');
  };

  const grant = async () => {
    await run('grant', bids.map((b) => [
      `Share bid ${Number(b.id) + 1}`,
      () => write(wallet, { address: sale.address, abi: saleAbi, functionName: 'grantView', args: [b.id, viewer as Address] }),
    ]));
    // Also after an error: the bids before it were shared.
    onShared();
  };

  return (
    <section className="panel wide" aria-labelledby="mine-title">
      <div className="panel-head">
        <h2 id="mine-title">Your bids</h2>
        {hidden && <button className="secondary" onClick={reveal} disabled={reading}>{reading ? 'Decrypting…' : 'Show my bids'}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <BidTable
        sale={sale} bids={bids} clear={clear} last="Status"
        describe={(b) => (b.claimed ? 'Claimed' : over ? 'Ready to claim' : 'Sealed')}
      />
      <p className="fine">Only you, and anyone you share a bid with, can decrypt this table. Showing it asks for a signature, not a transaction.</p>
      <div className="actions">
        {over && unclaimed.length > 0 && (
          <button onClick={claim} disabled={running}>
            {sale.phase === Phase.Failed ? 'Claim my refund' : 'Claim tokens and refund'}
          </button>
        )}
        {claimed && unwrappable === holder && (
          <button className="secondary" onClick={unwrap} disabled={running}>Unwrap to public {sale.symbol}</button>
        )}
      </div>
      <details>
        <summary>Show these bids to someone else</summary>
        <p className="fine">
          An accountant or auditor can be allowed to decrypt your bids. You cannot take this back. They open this page and
          connect the wallet you name here.
          {unclaimed.length > 0 && ' What you spent and received is added when you claim: share again after that to include it.'}
        </p>
        <div className="inline">
          <input aria-label="Address to share with" placeholder="0x…" value={viewer} onChange={(e) => setViewer(e.target.value.trim())} />
          <button className="secondary" onClick={grant} disabled={running || !isAddress(viewer)}>Share bids</button>
        </div>
      </details>
      <TaskView task={task} />
    </section>
  );
}
