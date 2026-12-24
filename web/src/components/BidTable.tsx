import { useState } from 'react';
import type { Hex } from 'viem';

import { fheFor } from '../lib/fhe.ts';
import { errorText, tokens, usd } from '../lib/format.ts';
import { isSet, type MyBid, type Sale } from '../lib/sale.ts';
import { whenReady } from '../lib/tx.ts';
import type { Connected } from '../lib/wallet.ts';

/** Decrypts the values of `bids` that the connected wallet may read. Asks for a signature, not a transaction. */
export function useReveal(sale: Sale, bids: MyBid[], wallet: Connected) {
  const [clear, setClear] = useState<Record<Hex, bigint>>({});
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const handles = bids.flatMap((b) => [b.rung, b.budget, b.spend, b.tokens]).filter(isSet);

  const reveal = async () => {
    setReading(true);
    setError('');
    try {
      const fhe = await fheFor(wallet.client);
      setClear(await whenReady(() => fhe.decryptMine(handles.map((handle) => ({ handle, contract: sale.address }))), 8));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReading(false);
    }
  };
  return { clear, reading, error, reveal, hidden: handles.some((h) => clear[h] === undefined) };
}

type Props = { sale: Sale; bids: MyBid[]; clear: Record<Hex, bigint>; last: string; describe: (bid: MyBid) => string };

export function BidTable({ sale, bids, clear, last, describe }: Props) {
  const cell = (h: Hex, f: (v: bigint) => string) =>
    !isSet(h) ? <td>–</td> : clear[h] === undefined ? <td><span className="redacted" aria-label="Sealed" /></td> : <td className="mono">{f(clear[h])}</td>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr><th scope="col">Bid</th><th scope="col">Limit price</th><th scope="col">Budget</th><th scope="col">Spent</th><th scope="col">{sale.symbol} received</th><th scope="col">{last}</th></tr>
        </thead>
        <tbody>
          {bids.map((b) => (
            <tr key={String(b.id)}>
              <td>{Number(b.id) + 1}</td>
              {cell(b.rung, (v) => usd(sale.ladder[Number(v)]!))}
              {cell(b.budget, usd)}
              {cell(b.spend, usd)}
              {cell(b.tokens, tokens)}
              <td>{describe(b)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
