import { useEffect, useReducer, useState } from 'react';
import type { Address, Hex } from 'viem';

import { saleAbi } from '../lib/abi.ts';
import { addressUrl, isLocal, publicClient } from '../lib/chain.ts';
import { errorText, short } from '../lib/format.ts';
import type { Sale } from '../lib/sale.ts';

const SHOWN = 20;
type Row = { id: number; bidder: Address; rung: Hex; budget: Hex };

/** Everything the contract stores about each bid, as any visitor can read it. */
export function ChainView({ sale }: { sale: Sale }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [tries, retry] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    let current = true;
    setError('');
    const ids = Array.from({ length: Math.min(sale.bidCount, SHOWN) }, (_, i) => sale.bidCount - 1 - i);
    Promise.all(ids.map(async (id) => {
      const b = await publicClient.readContract({ address: sale.address, abi: saleAbi, functionName: 'getBid', args: [BigInt(id)] });
      return { id, bidder: b.bidder, rung: b.rung, budget: b.budget };
    })).then((r) => { if (current) setRows(r); }, (e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [sale.address, sale.bidCount, tries]);

  return (
    <section className="panel wide" aria-labelledby="chain-title">
      <h2 id="chain-title">What the chain sees</h2>
      <p>
        Each bid is stored as an address and encrypted handles for its limit price and budget; a claim adds two more, for
        what was spent and received. A handle points to a ciphertext: it is not the value, and only the bidder, or someone
        the bidder names, can decrypt it.
      </p>
      {sale.bidCount === 0 && <p className="fine">No bids yet.</p>}
      {error && (
        <>
          <p className="error">Could not read the bids. {error}</p>
          <p><button className="secondary" onClick={retry}>Read the bids again</button></p>
        </>
      )}
      {rows.length > 0 && (
        <div className="scroll">
          <table className="mono handles">
            <thead><tr><th scope="col">Bid</th><th scope="col">Bidder</th><th scope="col">Limit price</th><th scope="col">Budget</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.id + 1}</td>
                  <td>
                    {isLocal ? short(r.bidder)
                      : <a href={addressUrl(r.bidder)} target="_blank" rel="noreferrer">{short(r.bidder)}</a>}
                  </td>
                  <td title={r.rung}>{short(r.rung)}</td>
                  <td title={r.budget}>{short(r.budget)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sale.bidCount > SHOWN && <p className="fine">Showing the latest {SHOWN} of {sale.bidCount} bids.</p>}
      {!isLocal && (
        <p className="fine"><a href={addressUrl(sale.address)} target="_blank" rel="noreferrer">Sale contract on BscScan</a></p>
      )}
    </section>
  );
}
