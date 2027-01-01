import { useEffect, useReducer, useState } from 'react';

import { errorText, short } from '../lib/format.ts';
import { SEARCHED, sharedBids, type Sale, type SharedBid } from '../lib/sale.ts';
import type { Connected } from '../lib/wallet.ts';
import { BidTable, useReveal } from './BidTable.tsx';

/** What an auditor sees: other people's bids that the connected wallet was allowed to decrypt. */
export function SharedBids({ sale, wallet, version }: { sale: Sale; wallet: Connected; version: number }) {
  const [bids, setBids] = useState<SharedBid[]>([]);
  const [failed, setFailed] = useState('');
  const [tries, retry] = useReducer((n: number) => n + 1, 0);
  const { clear, reading, error, reveal, hidden } = useReveal(sale, bids, wallet);

  useEffect(() => {
    let current = true;
    sharedBids(sale.address, sale.bidCount, wallet.address).then(
      (b) => { if (current) { setBids(b); setFailed(''); } },
      (e) => { if (current) setFailed(errorText(e)); },
    );
    return () => { current = false; };
  }, [sale.address, sale.bidCount, sale.claimedCount, wallet.address, version, tries]);

  if (failed) {
    return (
      <>
        <p className="error">Could not check for bids shared with you. {failed}</p>
        <p><button className="secondary" onClick={retry}>Check again</button></p>
      </>
    );
  }
  const partial = sale.bidCount > SEARCHED && (
    <p className="fine">Only the latest {SEARCHED} of {sale.bidCount} bids were searched for ones shared with you.</p>
  );
  if (bids.length === 0) return partial || null;
  const owner = new Map(bids.map((b) => [b.id, b.bidder]));
  return (
    <section className="panel wide" aria-labelledby="shared-title">
      <div className="panel-head">
        <h2 id="shared-title">Bids shared with you</h2>
        {hidden && <button className="secondary" onClick={reveal} disabled={reading}>{reading ? 'Decrypting…' : 'Read these bids'}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <BidTable sale={sale} bids={bids} clear={clear} last="Bidder" describe={(b) => short(owner.get(b.id)!)} />
      {partial}
      <p className="fine">
        The bidder allowed your address to decrypt these values. Reading them asks for a signature, not a transaction. A
        dash is a value that does not exist yet or was not shared: a bid shared before it was claimed has to be shared
        again to include the result.
      </p>
    </section>
  );
}
