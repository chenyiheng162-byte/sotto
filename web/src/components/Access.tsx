import { useEffect, useState } from 'react';
import { getAddress, isAddress, type Address } from 'viem';

import disclosures from '../disclosures.json';
import { reach, type Reach } from '../lib/access.ts';
import { acl, addressUrl, isLocal, publicClient, reader } from '../lib/chain.ts';
import { errorText } from '../lib/format.ts';
import { utcTime } from '../lib/page.ts';
import { saleAbi } from '../lib/abi.ts';
import type { Sale } from '../lib/sale.ts';

const SHOWN = 20;
const ANSWER: Record<Reach, string> = { all: 'Yes', some: 'Partly', none: 'No' };
type Row = { id: number; reach: Reach[] };

/** For each bid, who Zama's access contract lets decrypt it. Needs no wallet. */
export function Access({ sale, version, onReread }: { sale: Sale; version: number; onReread: () => void }) {
  // An auditor we named on a test sale with scripts/disclose.mjs, so that a visitor sees a "Yes" there too.
  const named = (disclosures as Record<string, { auditor: string; bid: number; grant: string }>)[getAddress(sale.address)];
  const [text, setText] = useState(named?.auditor ?? '');
  // Kept with the address they are about, so an answer never shows next to a different one.
  const [read, setRead] = useState<{ other?: Address; rows: Row[]; at: string }>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const other = isAddress(text) ? text : undefined;

  useEffect(() => {
    let current = true;
    setChecking(true);
    const ids = Array.from({ length: Math.min(sale.bidCount, SHOWN) }, (_, i) => sale.bidCount - 1 - i);
    Promise.all(ids.map(async (id) => {
      const bid = await publicClient.readContract({ address: sale.address, abi: saleAbi, functionName: 'getBid', args: [BigInt(id)] });
      const who = [bid.bidder, sale.issuer, 'public' as const, ...(other ? [other] : [])];
      return { id, reach: await Promise.all(who.map((w) => reach(reader, acl, bid, w))) };
    })).then(
      (rows) => { if (current) { setRead({ other, rows, at: utcTime(new Date()) }); setError(''); setChecking(false); } },
      (e) => { if (current) { setRead(undefined); setError(errorText(e)); setChecking(false); } },
    );
    return () => { current = false; };
  }, [sale.address, sale.bidCount, sale.claimedCount, sale.issuer, other, version]);

  if (sale.bidCount === 0) return null;
  // An address that does not parse gets no table: the old answer must not sit under the new text.
  const rows = text === '' || other ? read?.rows : undefined;
  const withOther = !!other && read?.other === other;
  return (
    <section className="panel wide" aria-labelledby="access-title">
      <h2 id="access-title">Who can read these bids</h2>
      <p>
        Read from Zama’s access contract, which decides who may decrypt each stored value. A bidder can let an auditor in.
        The issuer cannot let itself in.
      </p>
      <div className="inline check-address">
        <input aria-label="Check another address" placeholder="Check another address, 0x…" value={text} onChange={(e) => setText(e.target.value.trim())} />
        <button className="secondary" onClick={onReread} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>
      </div>
      {named && text === named.auditor && (
        <p className="fine">
          This is a test auditor. The bidder of bid {named.bid + 1}, a test wallet of ours,{' '}
          <a href={named.grant} target="_blank" rel="noreferrer">let it read that bid</a>.
        </p>
      )}
      {text !== '' && !other && <p className="error">That is not an address.</p>}
      {error && <p className="error">Not checked. {error}</p>}
      {!rows && !error && <p className="fine">Reading the access list…</p>}
      {other && rows && !withOther && !error && <p className="fine">Checking that address…</p>}
      {rows && (
        <div className="scroll">
          <table className="access">
            <thead>
              <tr>
                <th scope="col">Bid</th><th scope="col">Its bidder</th><th scope="col">Issuer</th><th scope="col">Public</th>
                {withOther && <th scope="col">Address</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.id + 1}</td>
                  {r.reach.slice(0, withOther ? 4 : 3).map((x, i) => <td key={i} className={x}>{ANSWER[x]}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sale.bidCount > SHOWN && <p className="fine">Showing the latest {SHOWN} of {sale.bidCount} bids.</p>}
      {rows && read && <p className="fine">Checked at {read.at}.</p>}
      <p className="fine">
        “No” means no access to the stored values. With few bids, the totals that a sale publishes can still show a budget.
        If the issuer also bid, it can read its own bid. The table does not cover Zama’s separate delegation feature, with
        which a wallet can lend out everything it may read in a contract.
        {!isLocal && <> <a href={addressUrl(acl)} target="_blank" rel="noreferrer">Access contract on BscScan</a></>}
      </p>
    </section>
  );
}
