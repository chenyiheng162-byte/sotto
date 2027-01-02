import { useMemo, useState } from 'react';
import { parseEventLogs } from 'viem';

import { factoryAbi } from '../lib/abi.ts';
import { deployment, publicClient } from '../lib/chain.ts';
import { afterSend } from '../lib/browserwallet.ts';
import { parseUsd, usd } from '../lib/format.ts';
import { raiseProblem } from '../lib/page.ts';
import { write } from '../lib/tx.ts';
import type { Connected } from '../lib/wallet.ts';
import { TaskView } from './TaskView.tsx';
import { useTask } from './useTask.ts';

const LENGTHS = [
  ['10 minutes', 600], ['1 hour', 3600], ['1 day', 86_400], ['3 days', 259_200], ['7 days', 604_800],
] as const;
const RUNGS = 8;
const LOTS = 200n;

export function Launch({ wallet, connect }: { wallet?: Connected; connect: () => void }) {
  const [form, setForm] = useState({
    name: '', symbol: '', supply: '1,000,000,000', share: '20', low: '100', high: '800', min: '', length: '3600',
  });
  const { task, run, running } = useTask();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const terms = useMemo(() => {
    const whole = (t: string) => (/^[\d,]+$/.test(t) ? BigInt(t.replace(/,/g, '')) : 0n);
    const supply = whole(form.supply);
    const share = Number(form.share);
    const low = parseUsd(form.low);
    const high = parseUsd(form.high);
    const min = form.min ? parseUsd(form.min) : 0n;
    if (!form.name.trim()) return 'Give the token a name.';
    if (!/^[A-Za-z0-9]{2,11}$/.test(form.symbol)) return 'Use 2 to 11 letters or digits for the symbol.';
    if (supply < 1000n || supply > 1_000_000_000_000n) return 'Total supply must be between 1,000 and 1 trillion.';
    if (!(share >= 1 && share <= 100)) return 'Sell between 1% and 100% of the supply.';
    const raise = raiseProblem(low, high, min);
    if (raise !== undefined || low === undefined || high === undefined || min === undefined) return raise!;
    const tokensPerLot = (supply * BigInt(Math.round(share * 100))) / 10_000n / LOTS;
    if (tokensPerLot === 0n) return 'The supply on sale is too small to split into lots.';
    // Even steps between the two ends, priced per lot.
    const ladder = Array.from({ length: RUNGS }, (_, i) => (low + ((high - low) * BigInt(i)) / BigInt(RUNGS - 1)) / LOTS);
    if (ladder[0] === 0n || ladder.some((p, i) => i > 0 && p <= ladder[i - 1]!)) return 'The raise range is too narrow.';
    return { supply, tokensPerLot, ladder, min };
  }, [form]);

  const submit = async () => {
    if (!wallet) return connect();
    if (typeof terms === 'string') return;
    let sale = '';
    const ok = await run('launch', [['Create the token and open the sale', async () => {
      const { timestamp } = await publicClient.getBlock();
      const hash = await write(wallet, {
        address: deployment!.factory, abi: factoryAbi, functionName: 'launch',
        args: [form.name.trim(), form.symbol.toUpperCase(), terms.supply, {
          lots: LOTS, tokensPerLot: terms.tokensPerLot, minRaise: terms.min, opensAt: 0,
          closesAt: Number(timestamp) + Number(form.length), ladder: terms.ladder, metadata: '',
        }],
      });
      const { logs } = await afterSend(hash, () => publicClient.getTransactionReceipt({ hash }));
      sale = parseEventLogs({ abi: factoryAbi, logs, eventName: 'SaleCreated' })[0]!.args.sale;
      return hash;
    }]]);
    if (ok) window.location.hash = `#/sale/${sale}`;
  };

  return (
    <div className="launch">
      <section className="prose">
        <h1>Launch a token</h1>
        <p>
          This creates a plain fixed-supply token and sells part of it by sealed bid. There is no owner, no mint function
          and no tax. Tokens you don’t put on sale go to your wallet, where everyone can see them.
        </p>
        <p>
          Bidders should know the risk before they bid: an issuer can bid on their own sale from other wallets to push
          the price up, and there is no allowlist to stop it. Sealed bids hide where such a bid sits, but do not remove
          the risk.
        </p>
      </section>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset>
          <legend>Token</legend>
          <div className="two">
            <label>Name<input value={form.name} onChange={set('name')} placeholder="Murmur" maxLength={40} /></label>
            <label>Symbol<input value={form.symbol} onChange={set('symbol')} placeholder="MURMUR" maxLength={11} /></label>
            <label>Total supply<input value={form.supply} onChange={set('supply')} inputMode="numeric" /></label>
            <label>Share on sale, %<input value={form.share} onChange={set('share')} inputMode="decimal" /></label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Price range</legend>
          <div className="two">
            <label>Raise at the lowest price, USDC<input value={form.low} onChange={set('low')} inputMode="decimal" /></label>
            <label>Raise at the highest price, USDC<input value={form.high} onChange={set('high')} inputMode="decimal" /></label>
            <label>Refund everyone below, USDC<input value={form.min} onChange={set('min')} inputMode="decimal" placeholder="No minimum" /></label>
            <label>Bidding lasts
              <select value={form.length} onChange={set('length')}>{LENGTHS.map(([t, s]) => <option key={s} value={s}>{t}</option>)}</select>
            </label>
          </div>
          {typeof terms !== 'string' && (
            <p className="fine">
              Bidders choose from {RUNGS} prices, from {usd(terms.ladder[0]!)} to {usd(terms.ladder.at(-1)!)} USDC per lot of{' '}
              {terms.tokensPerLot.toLocaleString('en-US')} tokens.
            </p>
          )}
        </fieldset>
        {typeof terms === 'string' && form.name !== '' && <p className="error">{terms}</p>}
        <button disabled={running || !deployment || (wallet !== undefined && typeof terms === 'string')}>
          {!wallet ? 'Connect wallet' : running ? 'Opening…' : 'Open the sale'}
        </button>
        <TaskView task={task} />
      </form>
    </div>
  );
}
