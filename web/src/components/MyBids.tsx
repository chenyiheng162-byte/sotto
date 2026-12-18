import { useState } from 'react';
import { isAddress, parseEventLogs, zeroHash, type Address, type Hex } from 'viem';

import { saleAbi, wrapperAbi } from '../lib/abi.ts';
import { publicClient } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { errorText, tokens, usd } from '../lib/format.ts';
import { isSet, Phase, type MyBid, type Sale } from '../lib/sale.ts';
import { whenReady, write } from '../lib/tx.ts';
import type { Connected } from '../lib/wallet.ts';
import { TaskView } from './TaskView.tsx';
import { useTask } from './useTask.ts';

type Props = { sale: Sale; bids: MyBid[]; wallet: Connected; onDone: () => void };

export function MyBids({ sale, bids, wallet, onDone }: Props) {
  const [clear, setClear] = useState<Record<Hex, bigint>>({});
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const [viewer, setViewer] = useState('');
  const { task, run, running } = useTask();
  if (bids.length === 0) return null;

  const handles = bids.flatMap((b) => [b.rung, b.budget, b.spend, b.tokens]).filter(isSet);
  const hidden = handles.some((h) => clear[h] === undefined);
  const over = sale.phase === Phase.Settled || sale.phase === Phase.Failed;
  const unclaimed = bids.filter((b) => !b.claimed);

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

  const claim = async () => {
    const ok = await run('claim', unclaimed.map((b) => [
      `Claim bid ${Number(b.id) + 1}`,
      () => write(wallet, { address: sale.address, abi: saleAbi, functionName: 'claim', args: [b.id] }),
    ]));
    if (ok) onDone();
  };

  const unwrap = async () => {
    const token = { address: sale.confidentialToken, abi: wrapperAbi } as const;
    let request: Hex = zeroHash;
    await run('unwrap', [
      ['Request the public tokens', async () => {
        const balance = await publicClient.readContract({ ...token, functionName: 'confidentialBalanceOf', args: [wallet.address] });
        if (!isSet(balance)) throw new Error(`You have no private ${sale.symbol} to unwrap.`);
        const hash = await write(wallet, { ...token, functionName: 'unwrap', args: [wallet.address, wallet.address, balance] });
        const { logs } = await publicClient.getTransactionReceipt({ hash });
        request = parseEventLogs({ abi: wrapperAbi, logs, eventName: 'UnwrapRequested' })[0]!.args.unwrapRequestId;
        return hash;
      }],
      [`Receive ${sale.symbol}`, async () => {
        const fhe = await fheFor(wallet.client);
        const { values, proof } = await whenReady(() => fhe.decryptPublic([request]));
        return write(wallet, { ...token, functionName: 'finalizeUnwrap', args: [request, values[0]!, proof] });
      }],
    ]);
  };

  const grant = async () => {
    await run('grant', bids.map((b) => [
      `Share bid ${Number(b.id) + 1}`,
      () => write(wallet, { address: sale.address, abi: saleAbi, functionName: 'grantView', args: [b.id, viewer as Address] }),
    ]));
  };

  const cell = (h: Hex, f: (v: bigint) => string) =>
    !isSet(h) ? <td>–</td> : clear[h] === undefined ? <td><span className="redacted" aria-label="Sealed" /></td> : <td className="mono">{f(clear[h])}</td>;

  return (
    <section className="panel wide" aria-labelledby="mine-title">
      <div className="panel-head">
        <h2 id="mine-title">Your bids</h2>
        {hidden && <button className="secondary" onClick={reveal} disabled={reading}>{reading ? 'Decrypting…' : 'Show my bids'}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="scroll">
        <table>
          <thead>
            <tr><th scope="col">Bid</th><th scope="col">Limit price</th><th scope="col">Budget</th><th scope="col">Spent</th><th scope="col">{sale.symbol} received</th><th scope="col">Status</th></tr>
          </thead>
          <tbody>
            {bids.map((b) => (
              <tr key={String(b.id)}>
                <td>{Number(b.id) + 1}</td>
                {cell(b.rung, (v) => usd(sale.ladder[Number(v)]!))}
                {cell(b.budget, usd)}
                {cell(b.spend, usd)}
                {cell(b.tokens, tokens)}
                <td>{b.claimed ? 'Claimed' : over ? 'Ready to claim' : 'Sealed'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine">Only you can decrypt this table. Showing it asks for a signature, not a transaction.</p>
      <div className="actions">
        {over && unclaimed.length > 0 && (
          <button onClick={claim} disabled={running}>
            {sale.phase === Phase.Failed ? 'Claim my refund' : 'Claim tokens and refund'}
          </button>
        )}
        {sale.phase === Phase.Settled && unclaimed.length === 0 && (
          <button className="secondary" onClick={unwrap} disabled={running}>Unwrap to public {sale.symbol}</button>
        )}
      </div>
      <details>
        <summary>Show these bids to someone else</summary>
        <p className="fine">An accountant or auditor can be allowed to decrypt your bids. You cannot take this back.</p>
        <div className="inline">
          <input aria-label="Address to share with" placeholder="0x…" value={viewer} onChange={(e) => setViewer(e.target.value.trim())} />
          <button className="secondary" onClick={grant} disabled={running || !isAddress(viewer)}>Share bids</button>
        </div>
      </details>
      <TaskView task={task} />
    </section>
  );
}
