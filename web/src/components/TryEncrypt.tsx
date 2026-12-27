import { useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';

import { isLocal } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { parseUsd, short, usd } from '../lib/format.ts';
import { budgetProblem } from '../lib/page.ts';
import type { Sale } from '../lib/sale.ts';
import { TaskView } from './TaskView.tsx';
import { useTask } from './useTask.ts';

// The proof is tied to the sender. Nobody holds this address's key, so the result can never be submitted.
const NOBODY: Address = '0x000000000000000000000000000000000000dEaD';

/** The real encryption step of a bid, for a visitor with no wallet. Nothing goes to the chain. */
export function TryEncrypt({ sale, rung }: { sale: Sale; rung: number }) {
  const [budget, setBudget] = useState('250');
  const [result, setResult] = useState<{ price: bigint; amount: bigint; rung: Hex; budget: Hex; proof: Hex }>();
  const { task, run, running } = useTask();
  const amount = parseUsd(budget);
  const problem = budgetProblem(budget, amount);
  // A result belongs to the inputs it was made from: changing either takes it off the page.
  // An encryption can run for minutes, so one that was started from earlier inputs must not arrive afterwards.
  const inputs = useRef(0);
  const drop = () => { inputs.current++; setResult(undefined); };
  useEffect(drop, [rung, sale.address]);

  const encrypt = async () => {
    if (!amount) return;
    drop();
    const turn = inputs.current;
    await run('try', [[isLocal ? 'Encrypt your price and budget in this browser (mock on this chain, nothing is downloaded)' : 'Encrypt your price and budget in this browser (the first time downloads about 8 MB: usually under a minute, up to a few minutes on a slow connection)', async () => {
      const fhe = await fheFor();
      const out = await fhe.encryptBid(sale.address, NOBODY, rung, amount);
      if (turn === inputs.current) setResult({ price: sale.ladder[rung]!, amount, ...out });
    }]]);
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); void encrypt(); }}>
      <label htmlFor="try-budget">Try it without a wallet: a budget in USDC</label>
      <input id="try-budget" inputMode="decimal" autoComplete="off" value={budget} onChange={(e) => { setBudget(e.target.value); drop(); }} />
      <p className="summary">Your limit is {usd(sale.ladder[rung]!)} USDC per lot. Choose another price on the ladder.</p>
      {problem && <p className="error">{problem}</p>}
      <button className="secondary" disabled={running || !amount}>{running ? 'Encrypting…' : 'Encrypt only'}</button>
      {(running || task?.error || result) && <TaskView task={task} />}
      {result && (
        <div className="sealed-result">
          <p>
            <b>{usd(result.price)}</b> and <b>{usd(result.amount)} USDC</b> became these two handles. A real bid puts them
            on chain with a {(result.proof.length - 2) / 2}-byte proof.
          </p>
          <dl className="mono">
            <dt>Limit price</dt><dd title={result.rung}>{short(result.rung)}</dd>
            <dt>Budget</dt><dd title={result.budget}>{short(result.budget)}</dd>
          </dl>
          <p className="fine">
            {isLocal
              ? 'Local test chain: nothing here is really encrypted.'
              : 'Nothing was sent to the chain. Zama’s testnet relayer checked the ciphertext to issue the proof.'}
          </p>
        </div>
      )}
    </form>
  );
}
