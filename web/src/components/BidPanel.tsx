import { useCallback, useEffect, useState } from 'react';
import { erc20Abi, parseAbi, zeroHash, type Hex } from 'viem';

import { saleAbi, wrapperAbi } from '../lib/abi.ts';
import { deployment, isLocal, publicClient } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { errorText, parseUsd, tokens, usd } from '../lib/format.ts';
import { budgetProblem, shieldSteps, type ShieldStep } from '../lib/page.ts';
import type { Sale } from '../lib/sale.ts';
import { whenReady, write } from '../lib/tx.ts';
import type { Connected } from '../lib/wallet.ts';
import { TaskView } from './TaskView.tsx';
import { TryEncrypt } from './TryEncrypt.tsx';
import { useTask } from './useTask.ts';

const FAUCET = 'https://www.bnbchain.org/en/testnet-faucet';
const FAUCET_DOCS = 'https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/';
const mintAbi = parseAbi(['function mint(address to, uint256 amount)']);
const SHIELD = [1000n, 5000n].map((n) => n * 10n ** 6n);

type Props = { sale: Sale; rung: number; wallet?: Connected; connect: () => void; onDone: () => void };

export function BidPanel({ sale, rung, wallet, connect, onDone }: Props) {
  const d = deployment!;
  const [budget, setBudget] = useState('');
  // Unknown until read: a node that does not answer is not the same as having no private balance.
  const [handle, setHandle] = useState<Hex>();
  const [unread, setUnread] = useState('');
  // Kept with the handle it was decrypted from: a slow answer must not pass for the balance after another wrap.
  const [decrypted, setDecrypted] = useState<{ handle: Hex; value: bigint }>();
  const balance = decrypted && decrypted.handle === handle ? decrypted.value : undefined;
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const { task, run, running } = useTask();
  const [submitted, setSubmitted] = useState<{ amount: bigint; price: bigint }>();
  const sealing = running && task?.name === 'bid' ? submitted : undefined;

  const refresh = useCallback(async () => {
    if (!wallet) return;
    setUnread('');
    try {
      setHandle(await publicBalance(wallet));
    } catch (e) {
      // The balance may have changed since it was last read, so the old one is not kept.
      setHandle(undefined);
      setUnread(errorText(e));
    }
  }, [wallet]);
  useEffect(() => void refresh(), [refresh]);

  const price = sale.ladder[rung]!;
  const amount = parseUsd(budget);
  const problem = budgetProblem(budget, amount);
  const fullAtLimit = amount === undefined ? undefined : (amount * sale.lotUnits) / price;

  if (!wallet) {
    return (
      <section className="panel" aria-labelledby="bid-title">
        <h2 id="bid-title">Place a sealed bid</h2>
        <p>Pick a price on the ladder, then connect a wallet to bid.</p>
        <button onClick={connect}>Connect wallet</button>
        <p className="fine">
          A real bid needs a little tBNB for gas. The <a href={FAUCET} target="_blank" rel="noreferrer">BNB Chain faucet</a>{' '}
          asks for 0.002 BNB on mainnet (<a href={FAUCET_DOCS} target="_blank" rel="noreferrer">other faucets</a>). With
          tBNB you can also <a href="#/launch">open your own 1-hour sale</a> and run it to the end.
        </p>
        <TryEncrypt sale={sale} rung={rung} />
      </section>
    );
  }

  const funded = handle !== undefined && handle !== zeroHash;

  const reveal = async () => {
    if (!funded) return;
    setReading(true);
    setReadError('');
    try {
      const fhe = await fheFor(wallet.client);
      const out = await whenReady(() => fhe.decryptMine([{ handle, contract: d.cusdc }]), 5);
      setDecrypted({ handle, value: out[handle]! });
    } catch (e) {
      setReadError(errorText(e));
    } finally {
      setReading(false);
    }
  };

  const shield = async (value: bigint) => {
    // A retry skips what an earlier attempt already did, so it never mints twice.
    const steps: Record<ShieldStep, [string, () => Promise<Hex>]> = {
      mint: ['Mint free test USDC', () => write(wallet, { address: d.usdc, abi: mintAbi, functionName: 'mint', args: [wallet.address, value] })],
      approve: ['Allow the private wrapper to take it', () => write(wallet, { address: d.usdc, abi: erc20Abi, functionName: 'approve', args: [d.cusdc, value] })],
      wrap: ['Turn it into private cUSDC', () => write(wallet, { address: d.cusdc, abi: wrapperAbi, functionName: 'wrap', args: [wallet.address, value] })],
    };
    await run('shield', async () => {
      const [balance, allowance] = await Promise.all([
        publicClient.readContract({ address: d.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.address] }),
        publicClient.readContract({ address: d.usdc, abi: erc20Abi, functionName: 'allowance', args: [wallet.address, d.cusdc] }),
      ]);
      return shieldSteps(balance, allowance, value).map((step) => steps[step]);
    });
    await refresh();
  };

  const submit = async () => {
    if (!amount || running || !funded || tooMuch) return;
    const ok = await run('bid', async () => {
      setSubmitted({ amount, price });
      const allowed = await publicOperator(wallet, sale.address);
      let sealed: { rung: Hex; budget: Hex; proof: Hex };
      return [
        ...(allowed ? [] : [[
          'Let this sale collect your budget until it closes',
          () => write(wallet, { address: d.cusdc, abi: wrapperAbi, functionName: 'setOperator', args: [sale.address, sale.closesAt] }),
        ] as [string, () => Promise<Hex>]]),
        [isLocal ? 'Encrypt your price and budget in this browser (mock on this chain, nothing is downloaded)' : 'Encrypt your price and budget in this browser (the first time downloads about 8 MB: usually under a minute, up to a few minutes on a slow connection)', async () => {
          const fhe = await fheFor(wallet.client);
          sealed = await fhe.encryptBid(sale.address, wallet.address, rung, amount);
        }],
        ['Submit the sealed bid', () =>
          write(wallet, { address: sale.address, abi: saleAbi, functionName: 'bid', args: [sealed.rung, sealed.budget, sealed.proof] })],
      ];
    });
    if (ok) setBudget('');
    // Also after an error: a step before it may have landed, and the page must not offer it again.
    await refresh();
    onDone();
  };

  const tooMuch = amount !== undefined && balance !== undefined && amount > balance;

  return (
    <section className="panel" aria-labelledby="bid-title">
      <h2 id="bid-title">Place a sealed bid</h2>
      <div className="balance">
        <span>Private balance</span>
        {unread ? <button className="quiet" onClick={() => void refresh()}>Read again</button>
          : handle === undefined ? <b>Reading…</b>
          : handle === zeroHash ? <b>None yet</b>
          : balance !== undefined ? <b className="mono">{usd(balance)} cUSDC</b>
          : <button className="quiet" onClick={reveal} disabled={reading}>{reading ? 'Decrypting…' : 'Show my balance'}</button>}
      </div>
      {unread && <p className="error">Could not read your private balance. {unread}</p>}
      {readError && <p className="error">{readError}</p>}
      <div className="shield">
        <span>Get free test cUSDC</span>
        {SHIELD.map((v) => (
          <button key={String(v)} className="secondary" disabled={running} onClick={() => shield(v)}>{Number(v / 10n ** 6n).toLocaleString('en-US')}</button>
        ))}
      </div>
      <p className="fine">This step is public, so use an amount larger than your bid. Otherwise it hints at your budget.</p>

      {sale.bidCount < 10 && (
        <p className="fine">
          {sale.bidCount === 0
            ? 'No bids yet. If yours stays the only one, the totals published after closing give away your budget, and can give away your limit price too.'
            : `Only ${sale.bidCount} ${sale.bidCount === 1 ? 'bid' : 'bids'} so far. With this few, the totals published after closing can say a lot about yours.`}
        </p>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label htmlFor="budget">Most you want to spend, in USDC</label>
        <input id="budget" inputMode="decimal" autoComplete="off" placeholder="250" value={budget} readOnly={!!sealing} onChange={(e) => setBudget(e.target.value)} />
        <p className="summary">
          {sealing ? (
            <>Sealing this bid: up to {usd(sealing.amount)} USDC with a limit of {usd(sealing.price)} per lot. Choosing another price now does not change it.</>
          ) : amount && fullAtLimit !== undefined ? (
            <>
              If filled in full at your limit of {usd(price)} USDC per lot, your bid would buy {tokens(fullAtLimit)} {sale.symbol}.
              You may get a partial fill or no tokens. Any unused budget comes back to you.
            </>
          ) : (
            <>Your limit is {usd(price)} USDC per lot of {tokens(sale.lotUnits)} {sale.symbol}. Choose another price on the ladder.</>
          )}
        </p>
        {problem && <p className="error" role="alert">{problem}</p>}
        {amount !== undefined && funded && balance === undefined && (
          <p className="fine">A bid above your private balance counts as zero and still costs gas. “Show my balance” checks it first.</p>
        )}
        {tooMuch && <p className="error">That is more than your private balance. The contract would count this bid as zero.</p>}
        <button className="seal" disabled={running || !amount || tooMuch || !funded}>
          {running && task?.name === 'bid' ? 'Sealing…' : 'Seal bid'}
        </button>
        {handle === zeroHash && <p className="fine">You need private USDC before you can bid.</p>}
      </form>
      <TaskView task={task} />
    </section>
  );
}

const publicBalance = (w: Connected) =>
  publicClient.readContract({ address: deployment!.cusdc, abi: wrapperAbi, functionName: 'confidentialBalanceOf', args: [w.address] });
const publicOperator = (w: Connected, sale: `0x${string}`) =>
  publicClient.readContract({ address: deployment!.cusdc, abi: wrapperAbi, functionName: 'isOperator', args: [w.address, sale] });
