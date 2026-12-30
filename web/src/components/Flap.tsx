import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  bytesToHex, erc20Abi, formatEther, formatUnits, parseEther, parseEventLogs, zeroAddress, zeroHash, type Address, type Hex,
} from 'viem';

import { saleAbi, wrapperAbi } from '../lib/abi.ts';
import { addressUrl, chain, isLocal, publicClient, txUrl } from '../lib/chain.ts';
import { fheFor } from '../lib/fhe.ts';
import { duration, errorText, parseUsd, short, tokens, usd } from '../lib/format.ts';
import {
  encodeForm, flap, FLAP_PORTAL, launcherAbi, listLaunchers, loadLaunch, portalAbi, readFlapTestnet, type Launch,
} from '../lib/flap.ts';
import { abortReady, budgetProblem, graceEnds, LAUNCH_GRACE_SECONDS, SETTLE_GRACE_SECONDS, shieldSteps, voidReady, type ShieldStep } from '../lib/page.ts';
import { myBids, Phase, type MyBid } from '../lib/sale.ts';
import { afterSend } from '../lib/browserwallet.ts';
import { assertCanPay, whenReady, write } from '../lib/tx.ts';
import { finishUnwrap, requestUnwrap } from '../lib/unwrap.ts';
import type { Connected } from '../lib/wallet.ts';
import { Ladder } from './Ladder.tsx';
import { useReveal } from './BidTable.tsx';
import { TaskView } from './TaskView.tsx';
import { useNow } from './useNow.ts';
import { useTask, type Actions } from './useTask.ts';

const DOCS = 'https://github.com/chenyiheng162-byte/sotto/blob/main/docs/FLAP.md';

/** Test BNB is scarce, so testnet rounds are a thousandth of the local ones. */
const [FLOOR, CEILING, SHIELD] = (isLocal ? ['1', '4', '5'] : ['0.001', '0.004', '0.005']).map((v) => parseEther(v)) as [bigint, bigint, bigint];

type Props = { address?: Address; wallet?: Connected; connect: () => void };

export function Flap({ address, wallet, connect }: Props) {
  if (address && flap) return <LaunchPage address={address} wallet={wallet} connect={connect} />;
  return (
    <>
      <section className="intro">
        <h1>A sealed raise that opens the pool.</h1>
        <p>
          A Flap Pool Launch with sealed bids. Bids are encrypted, in confidential WBNB, every winner pays one price,
          and the whole raise seeds the token’s pool at that price.
        </p>
      </section>
      {flap ? (
        <>
          <p className="banner wait">
            {isLocal
              ? <><b>Local demo.</b> A local chain, a stand-in for Flap’s Portal and mock encryption. No real funds.</>
              : <><b>BSC testnet.</b> Flap’s real Portal and real Zama encryption, up to the launch. {FLOOR_NOTE} A launch priced in Flap’s test dollar did complete: <a href={LAUNCH_TX} target="_blank" rel="noreferrer">launch transaction</a>.</>}
          </p>
          <div className="columns">
            <Launches />
            <Create wallet={wallet} connect={connect} />
          </div>
          {!isLocal && <Recording />}
        </>
      ) : (
        <>
          <p className="banner wait">
            <b>Not on BSC testnet yet.</b> Sotto’s Launcher factory is not deployed there, so nothing can be bid or
            launched from this site. On live testnet state, Flap’s real Portal and three bids under real Zama encryption have
            been <a href={`${DOCS}#dry-run-on-live-testnet-state`}>dry-run together</a>. Watch the full flow below, or <a href={`${DOCS}#run-it`}>run it yourself</a>.
          </p>
          <Recording />
        </>
      )}
      <Testnet />
    </>
  );
}

const LAUNCH_TX = txUrl('0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9');
const FLOOR_NOTE = 'A test raise is far below the roughly 1,500 USD that Flap asks for before it creates a pool, so a BNB round opened here stops before that step.';

/** For the published site, where the whole flow cannot run. */
function Recording() {
  return (
    <section className="wide" id="recording">
      <h2>One launch, start to finish</h2>
      <video controls muted playsInline preload="metadata" poster={`${import.meta.env.BASE_URL}flap-demo.jpg`}
        src={`${import.meta.env.BASE_URL}flap-demo.mp4`}
        aria-label="Captioned screen recording of a sealed Flap launch on a local chain" />
      <p className="fine">Under a minute, silent, with captions, played at 1.3x. Recorded on a local chain with a stand-in Portal and mock encryption.</p>
      <h3>Against Flap’s real Portal</h3>
      <p>
        On BSC testnet, a sealed round with our own test bidders, priced in Flap’s test dollar, went all the way:{' '}
        <a href={LAUNCH_TX} target="_blank" rel="noreferrer">the launch</a> opened a PancakeSwap pool at the certified
        price, and both winners redeemed their vouchers.
      </p>
      <p>
        A round priced in BNB has launched only on local forks of BSC testnet: one that raised 20 BNB opened its PancakeSwap pool at exactly the price
        the round certified, and vouchers redeemed 1:1. It took two forks, with the result carried from one to the
        other: <a href={DOCS}>how it works, what was checked and what is missing</a>.
      </p>
    </section>
  );
}

/** A live, read-only look at the real Portal. */
function Testnet() {
  const [state, setState] = useState<string>();
  const read = () => {
    setState('Reading BSC testnet…');
    readFlapTestnet().then(
      (r) => setState(r.bytes
        ? `Block ${r.block.toLocaleString('en-US')}: Flap’s Portal has ${r.bytes.toLocaleString('en-US')} bytes of code.`
        : `Block ${r.block.toLocaleString('en-US')}: no code at that address.`),
      (e) => setState(errorText(e)),
    );
  };
  return (
    <section className="panel wide" id="testnet">
      <h2>Flap’s real Portal on BSC testnet</h2>
      <p className="fine">Read-only. No wallet, no signature. <span className="mono">{FLAP_PORTAL}</span></p>
      <button className="secondary" onClick={read}>Read it now</button>
      {state && <p role="status">{state}</p>}
    </section>
  );
}

function Launches() {
  const [all, setAll] = useState<Awaited<ReturnType<typeof listLaunchers>>>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setAll(await listLaunchers());
      setError('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void load(), [load]);
  return (
    <section>
      <h2>Launches</h2>
      <p className="fine">
        {isLocal
          ? 'Every launch on this local chain.'
          : 'Only the recorded launch is listed here. A launch you create opens from its own link; keep that link to come back to it.'}
      </p>
      {error && (
        <>
          <p className="error">{error}</p>
          <p><button className="secondary" onClick={() => void load()} disabled={loading}>{loading ? 'Retrying…' : 'Retry'}</button></p>
        </>
      )}
      {!all && !error && <p className="empty">Loading launches…</p>}
      {all?.length === 0 && <p className="empty">None yet.</p>}
      <ul>
        {all?.map((l) => <li key={l.address}><a href={`#/flap/${l.address}`}><b>{l.name}</b> <span className="mono">{l.symbol}</span></a></li>)}
      </ul>
    </section>
  );
}

function Create({ wallet, connect }: { wallet?: Connected; connect: () => void }) {
  const [name, setName] = useState('Murmur');
  const [symbol, setSymbol] = useState('MUR');
  const { task, run, running } = useTask();
  // The factory only asks for non-empty strings, so hold the same line as the plain launch form.
  const problem = !name.trim() ? 'Give the token a name.'
    : !/^[A-Za-z0-9]{2,11}$/.test(symbol) ? 'Use 2 to 11 letters or digits for the symbol.' : '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!wallet) return connect();
    if (problem) return;
    let launcher: Address;
    const ok = await run('create', [['Create the Launcher through the Portal', async () => {
      const closesAt = (await publicClient.getBlock()).timestamp + 3600n;
      const args = [flap!.factory, encodeForm({ name: name.trim(), symbol: symbol.toUpperCase(), floorRaise: FLOOR, ceilingRaise: CEILING, closesAt })] as const;
      const hash = await write(wallet, { address: flap!.portal, abi: portalAbi, functionName: 'newLauncher', args });
      // The address is read from this transaction: a simulated one changes when another launch lands first.
      const { logs } = await afterSend(hash, () => publicClient.getTransactionReceipt({ hash }));
      launcher = parseEventLogs({ abi: launcherAbi, logs, eventName: 'LauncherOpened' })[0]!.address;
      return hash;
    }]]);
    if (ok) window.location.hash = `#/flap/${launcher!}`;
  };

  return (
    <section className="panel">
      <h2>New launch</h2>
      <p className="fine">1,000,000,000 tokens in the sealed round, four prices for a raise of {formatEther(FLOOR)} to {formatEther(CEILING)} BNB, one hour to bid.</p>
      <form onSubmit={submit}>
        <label>Token name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
        <label>Symbol<input id="flap-symbol" value={symbol} onChange={(e) => setSymbol(e.target.value)} maxLength={11} /></label>
        {problem && <p className="error">{problem}</p>}
        <button className="seal" disabled={running || (wallet !== undefined && !!problem)}>{wallet ? 'Open the sealed round' : 'Connect wallet'}</button>
      </form>
      <TaskView task={task} />
    </section>
  );
}

function LaunchPage({ address, wallet, connect }: { address: Address; wallet?: Connected; connect: () => void }) {
  const [launch, setLaunch] = useState<Launch>();
  const [mine, setMine] = useState<{ owner?: Address; bids: MyBid[] }>({ bids: [] });
  const [error, setError] = useState('');
  const [rung, setRung] = useState(2);
  const now = useNow();

  // As on the sale page: a slow poll must not overwrite a newer answer.
  const asked = useRef(0);
  const shown = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++asked.current;
    try {
      const l = await loadLaunch(address);
      const bids = wallet ? await myBids(l.sale.address, wallet.address) : [];
      if (turn < shown.current) return;
      shown.current = turn;
      setMine({ owner: wallet?.address, bids });
      setLaunch(l);
      setError('');
    } catch (e) {
      if (turn >= shown.current) setError(errorText(e));
    }
  }, [address, wallet]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, isLocal ? 4000 : 12_000);
    return () => clearInterval(timer);
  }, [refresh]);

  if (!launch) {
    return (
      <section className="sale-head">
        <p className="back"><a href="#/flap">Flap launches</a></p>
        <h1>This launch</h1>
        {error ? (
          <>
            <p className="error">Could not load this launch. {error}</p>
            <p className="fine">This page retries on its own every few seconds.</p>
            <p><button className="secondary" onClick={() => void refresh()}>Retry now</button></p>
          </>
        ) : (
          <p className="empty">Loading launch…</p>
        )}
      </section>
    );
  }
  const { sale } = launch;
  // `now` is already chain time: adding the chain's lead over this computer again would close bidding early.
  const open = sale.phase === Phase.Bidding && now < sale.closesAt;
  const c = sale.certificate;

  return (
    <>
      <section className="sale-head">
        <p className="back"><a href="#/flap">Flap launches</a></p>
        <h1>{sale.name.replace(' launch voucher', '')} <span className="mono">{sale.symbol.slice(1)}</span></h1>
        <dl className="facts">
          <div><dt>Sealed round sells</dt><dd>1,000,000,000 vouchers</dd></div>
          <div><dt>Paid in</dt><dd>confidential WBNB</dd></div>
          <div><dt>Sealed bids</dt><dd>{sale.bidCount}</dd></div>
          <div><dt>Launcher</dt><dd className="mono">{isLocal ? short(address) : <a href={addressUrl(address)} target="_blank" rel="noreferrer">{short(address)}</a>}</dd></div>
        </dl>
      </section>
      <p className="banner wait">
        {isLocal
          ? <><b>Local demo.</b> Stand-in Portal (not Flap’s), mock encryption, no real funds.</>
          : <><b>BSC testnet.</b> Created through Flap’s real Portal, with real Zama encryption. {FLOOR_NOTE} A launch priced in Flap’s test dollar did complete: <a href={LAUNCH_TX} target="_blank" rel="noreferrer">launch transaction</a>.</>}
      </p>
      {sale.phase === Phase.Settled && (
        <p className="banner done"><b>{usd(c.price)} BNB per lot.</b> Certified raise {usd(c.raised)} BNB. Every winner pays this price.</p>
      )}
      {error && <p className="error">Could not refresh. {error}</p>}
      <div className="columns">
        <Ladder sale={sale} unit="BNB" picked={open ? rung : undefined} onPick={open ? setRung : undefined} />
        <div className="side">
          {open
            ? <Bid key={wallet?.address} launch={launch} rung={rung} wallet={wallet} connect={connect} onDone={refresh} />
            : <Steps launch={launch} now={now} wallet={wallet} connect={connect} onDone={refresh} />}
        </div>
      </div>
      {wallet && mine.owner === wallet.address && mine.bids.length > 0 && (
        <Mine key={wallet.address} launch={launch} bids={mine.bids} wallet={wallet} onDone={refresh} />
      )}
    </>
  );
}

type Acting = { launch: Launch; wallet?: Connected; connect: () => void; onDone: () => void };

function Bid({ launch, rung, wallet, connect, onDone }: Acting & { rung: number }) {
  const [budget, setBudget] = useState('');
  const [funded, setFunded] = useState(false);
  const [leftover, setLeftover] = useState(false);
  const { task, run, running } = useTask();
  const [submitted, setSubmitted] = useState<{ amount: bigint; price: bigint }>();
  const sealing = running && task?.name === 'bid' ? submitted : undefined;
  const { sale } = launch;
  const amount = parseUsd(budget); // confidential WBNB has six decimals too
  const problem = budgetProblem(budget, amount, 'BNB');
  const pay = { address: flap!.cwbnb, abi: wrapperAbi } as const;

  const refresh = useCallback(async () => {
    if (!wallet) return;
    const handle = await publicClient.readContract({ ...pay, functionName: 'confidentialBalanceOf', args: [wallet.address] });
    setFunded(handle !== zeroHash);
    setLeftover(await hasLeftover(wallet.address));
  }, [wallet]);
  useEffect(() => void refresh().catch(() => undefined), [refresh]);

  const shield = async () => {
    if (!wallet) return;
    // A retry skips what an earlier attempt already did, so it never wraps twice.
    const steps: Record<ShieldStep, [string, () => Promise<Hex>]> = {
      // Wrapping is public, so it is done in a round amount and apart from any bid.
      mint: [`Wrap ${formatEther(SHIELD)} test BNB`, () => wrapNative(wallet, SHIELD)],
      approve: ['Allow the wrapper to take it', () => write(wallet, { address: flap!.wbnb, abi: erc20Abi, functionName: 'approve', args: [flap!.cwbnb, SHIELD] })],
      wrap: ['Make it confidential WBNB', () => write(wallet, { ...pay, functionName: 'wrap', args: [wallet.address, SHIELD] })],
    };
    await run('shield', async () => {
      const [balance, allowance] = await Promise.all([
        publicClient.readContract({ address: flap!.wbnb, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.address] }),
        publicClient.readContract({ address: flap!.wbnb, abi: erc20Abi, functionName: 'allowance', args: [wallet.address, flap!.cwbnb] }),
      ]);
      return shieldSteps(balance, allowance, SHIELD).map((step) => steps[step]);
    });
    await refresh().catch(() => undefined);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!wallet) return connect();
    if (!amount || !funded || running) return;
    const ok = await run('bid', async () => {
      setSubmitted({ amount, price: sale.ladder[rung]! });
      const allowed = await publicClient.readContract({ ...pay, functionName: 'isOperator', args: [wallet.address, sale.address] });
      let sealed: { rung: Hex; budget: Hex; proof: Hex };
      return [
        ...(allowed ? [] : [['Let this sale collect the budget', () => write(wallet, { ...pay, functionName: 'setOperator', args: [sale.address, sale.closesAt] })]] as [string, () => Promise<Hex>][]),
        [isLocal ? 'Encrypt price and budget (mock on this chain)' : 'Encrypt price and budget in this browser', async () => {
          const fhe = await fheFor(wallet.client);
          sealed = await fhe.encryptBid(sale.address, wallet.address, rung, amount);
        }],
        ['Submit the sealed bid', () =>
          write(wallet, { address: sale.address, abi: saleAbi, functionName: 'bid', args: [sealed.rung, sealed.budget, sealed.proof] })],
      ];
    });
    if (ok) setBudget('');
    onDone();
  };

  return (
    <section className="panel">
      <h2>Place a sealed bid</h2>
      <p className="fine">
        {sealing
          ? `Sealing this bid: up to ${usd(sealing.amount)} BNB with a limit of ${usd(sealing.price)} per lot. Choosing another price now does not change it.`
          : `Limit ${usd(sale.ladder[rung]!)} BNB per lot. Pick another price on the ladder.`}
      </p>
      {wallet && (
        <>
          <p className="fine">Wrapping shows its amount on chain, so wrap a round sum first. A bid above your confidential balance counts as zero.</p>
          <button type="button" className="secondary" disabled={running} onClick={shield}>Make {formatEther(SHIELD)} BNB confidential</button>
          {leftover && (
            <button type="button" className="secondary" disabled={running} onClick={() => void unwrapLeftover(wallet, run).then(refresh)}>
              Unwrap leftover confidential WBNB
            </button>
          )}
        </>
      )}
      <form onSubmit={submit}>
        <label htmlFor="budget">Most you want to spend, in BNB</label>
        <input id="budget" inputMode="decimal" autoComplete="off" placeholder={isLocal ? '1.5' : '0.0015'} value={budget} readOnly={!!sealing} onChange={(e) => setBudget(e.target.value)} />
        {problem && <p className="error" role="alert">{problem}</p>}
        <button className="seal" disabled={running || (!!wallet && (!amount || !funded))}>{!wallet ? 'Connect wallet' : running ? 'Working…' : 'Seal bid'}</button>
      </form>
      <TaskView task={task} />
    </section>
  );
}

const depositAbi = [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const;
/** `write` only takes non-payable calls, so wrapping BNB is sent here. */
async function wrapNative(wallet: Connected, value: bigint): Promise<Hex> {
  await assertCanPay(wallet, value);
  const hash = await wallet.client.writeContract({
    address: flap!.wbnb, abi: depositAbi, functionName: 'deposit', value, account: wallet.client.account!, chain: wallet.client.chain,
  });
  const receipt = await afterSend(hash, () => publicClient.waitForTransactionReceipt({ hash }));
  if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.');
  return hash;
}

// Unwrapping everything leaves a new, encrypted zero behind, which looks like any other balance on chain. The handle it
// leaves is remembered with its request, and while the balance is still that handle nothing is left to unwrap.
const emptied = new Map<string, string>();
const emptiedKey = (wrapper: Address, holder: Address) => `sotto.emptied.${chain.id}.${wrapper}.${holder}`;
const balanceHandle = (wrapper: Address, holder: Address) =>
  publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'confidentialBalanceOf', args: [holder] });

async function rememberEmptied(wrapper: Address, holder: Address, request: Hex) {
  const handle = await balanceHandle(wrapper, holder).catch(() => undefined);
  if (!handle) return;
  emptied.set(emptiedKey(wrapper, holder), `${handle}:${request}`);
  try { localStorage.setItem(emptiedKey(wrapper, holder), `${handle}:${request}`); } catch { /* storage is blocked */ }
}

/** Whether this browser saw `handle` left by an unwrap of everything, and that unwrap has since arrived. */
async function isEmptied(wrapper: Address, holder: Address, handle: Hex): Promise<boolean> {
  let saved = emptied.get(emptiedKey(wrapper, holder));
  try { saved ??= localStorage.getItem(emptiedKey(wrapper, holder)) ?? undefined; } catch { /* storage is blocked */ }
  const [left, request] = saved?.split(':') ?? [];
  if (left !== handle) return false;
  // Until the plain amount has arrived, the button is still what finishes it.
  return await publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'unwrapRequester', args: [request as Hex] }) === zeroAddress;
}

async function hasLeftover(holder: Address): Promise<boolean> {
  const handle = await balanceHandle(flap!.cwbnb, holder);
  return handle !== zeroHash && !await isEmptied(flap!.cwbnb, holder, handle);
}

/** Turns the wallet's leftover confidential WBNB back into WBNB. The amount becomes public. */
async function unwrapLeftover(wallet: Connected, run: ReturnType<typeof useTask>['run']) {
  let request: Hex;
  await run('unwrap-cwbnb', [
    ['Request the WBNB (this makes the amount public)', async () => {
      const { id, tx } = await requestUnwrap(flap!.cwbnb, wallet.address, 0, async () => {
        const balance = await balanceHandle(flap!.cwbnb, wallet.address);
        if (balance === zeroHash) throw new Error('You have no confidential WBNB to unwrap.');
        return write(wallet, { address: flap!.cwbnb, abi: wrapperAbi, functionName: 'unwrap', args: [wallet.address, wallet.address, balance] });
      });
      request = id;
      // Only a request sent just now took the whole balance; an older one may have left something behind.
      if (tx) await rememberEmptied(flap!.cwbnb, wallet.address, id);
      return tx;
    }],
    ['Receive WBNB', () => finishUnwrap(wallet, flap!.cwbnb, wallet.address, request)],
  ]);
}

/** From a closed round to a pool: close, certify, unwrap the raise, launch. Anyone can run each step. */
function Steps({ launch, now, wallet, connect, onDone }: Acting & { now: number }) {
  const { task, run, running } = useTask();
  const { sale, address } = launch;
  const at = { address: sale.address, abi: saleAbi } as const;
  const launcher = { address, abi: launcherAbi } as const;
  const act = async (name: string, steps: Actions) => {
    if (!wallet) return connect();
    await run(name, steps);
    onDone();
  };

  const settle = () => {
    let certificate: { values: bigint[]; proof: Hex };
    return act('settle', [
      ...(sale.phase === Phase.Bidding
        ? [['Find the clearing price under encryption', () => write(wallet!, { ...at, functionName: 'close' })] as Actions[number]]
        : []),
      // With no bids there is nothing to certify: closing already ended the sale.
      ...(sale.bidCount === 0 ? [] : [['Decrypt the three public numbers', async () => {
        const handles = await publicClient.readContract({ ...at, functionName: 'certificateHandles' });
        const fhe = await fheFor(wallet!.client);
        certificate = await whenReady(() => fhe.decryptPublic([...handles]));
      }],
      ['Settle the sale with them', () => {
        const [r, demandAt, above] = certificate.values;
        return write(wallet!, { ...at, functionName: 'finalize', args: [Number(r), demandAt!, above!, certificate.proof] });
      }]] as Actions),
    ]);
  };

  const unwrap = () => {
    let request: Hex;
    return act('raise', [
      ['Unwrap the raise', async () => {
        const { id, tx } = await requestUnwrap(flap!.cwbnb, address, sale.closesAt, () => write(wallet!, { ...launcher, functionName: 'unwrapProceeds' }));
        request = id;
        return tx;
      }],
      ['Pay the Launcher in WBNB', () => finishUnwrap(wallet!, flap!.cwbnb, address, request)],
    ]);
  };

  const abort = () => act('abort', [['Abort the launch and open refunds', () =>
    write(wallet!, { ...launcher, functionName: 'abort' })]]);
  const voidStale = () => act('void', [['Void the sale and open refunds', () =>
    write(wallet!, { ...at, functionName: 'voidStale' })]]);

  // The stand-in Portal takes any salt. Flap's wants a token address ending in 7777 (see scripts/flap-fork.ts).
  const go = () => act('launch', [['Launch: the raise becomes the pool', () =>
    write(wallet!, { ...launcher, functionName: 'launch', args: [bytesToHex(crypto.getRandomValues(new Uint8Array(32)))] })]]);

  if (sale.phase === Phase.Failed) {
    return (
      <section className="panel">
        <h2>Nothing was sold</h2>
        <p>The round ended without a raise. Every bidder can claim a full refund below, and no token is created.</p>
        <TaskView task={task} />
      </section>
    );
  }
  // Somebody called abort(): the launch is off and the raise is shared among the vouchers.
  if (launch.stage === 2) {
    return (
      <section className="panel">
        <h2>Refunds are open</h2>
        <p>The launch was called off, so no token is created. Winners claim below, then redeem their vouchers for their share of the raise in WBNB.</p>
        <p className="fine">The part of a budget that was not spent comes back with the claim.</p>
        <TaskView task={task} />
      </section>
    );
  }
  if (launch.stage === 1) {
    return (
      <section className="panel">
        <h2>Launched</h2>
        <p>{formatEther(launch.proceeds)} BNB went into the pool with tokens at the certified price.</p>
        <p className="fine">Token <span className="mono">{short(launch.token)}</span>, pool <span className="mono">{short(launch.pool)}</span>{isLocal && ' (placeholders from the stand-in Portal)'}. Claim below, then redeem 1:1.</p>
        <TaskView task={task} />
      </section>
    );
  }
  const settled = sale.phase === Phase.Settled;
  const paid = settled && launch.held >= launch.proceeds;
  return (
    <section className="panel">
      <h2>{!settled ? 'Certify the price' : !paid ? 'Move the raise' : 'Launch'}</h2>
      {!settled && <p>Bidding is over. Only three numbers are decrypted; each bid stays sealed.</p>}
      {settled && !paid && <p>The sale owes the Launcher {formatEther(launch.proceeds)} BNB in confidential WBNB.</p>}
      {paid && <p>The Launcher holds {formatEther(launch.held)} WBNB.</p>}
      {paid && !isLocal && <p className="fine">{FLOOR_NOTE}</p>}
      {paid && (
        <>
          <p className="fine">
            {abortReady(sale.closesAt, now)
              ? 'Fourteen days have passed since bidding closed, so anyone can abort this launch instead. Vouchers then redeem for this WBNB, in proportion to what each winner spent.'
              : `If the launch has not happened by ${graceEnds(sale.closesAt, LAUNCH_GRACE_SECONDS)} (UTC), fourteen days after bidding closed, anyone can abort it and vouchers redeem for this WBNB instead. The Flap Guardian can abort sooner.`}
          </p>
          <button className="secondary" disabled={running || !abortReady(sale.closesAt, now)} onClick={abort}>
            Abort the launch and open refunds
          </button>
        </>
      )}
      {!settled && (
        <>
          <p className="fine">
            {voidReady(sale.closesAt, now)
              ? 'Seven days have passed since bidding closed without a certified price, so anyone can void this sale instead. Every bidder then claims a full refund.'
              : `If the price is still not certified on ${graceEnds(sale.closesAt, SETTLE_GRACE_SECONDS)} (UTC), seven days after bidding closed, anyone can void this sale and every bidder claims a full refund.`}
          </p>
          <button className="secondary" disabled={running || !voidReady(sale.closesAt, now)} onClick={voidStale}>
            Void this sale and open refunds
          </button>
        </>
      )}
      {(!paid || isLocal) && <button disabled={running} onClick={!settled ? settle : !paid ? unwrap : go}>
        {!wallet ? 'Connect wallet' : running ? 'Working…' : !settled ? 'Close and settle' : !paid ? 'Unwrap the raise' : 'Launch on the stand-in Portal'}
      </button>}
      <TaskView task={task} />
      {sale.phase === Phase.Bidding && sale.bidCount === 0 && <p className="fine">No bids were placed.</p>}
    </section>
  );
}

/** The bidder's own view: decrypt, claim, unwrap the voucher, redeem it for the Flap token. */
function Mine({ launch, bids, wallet, onDone }: { launch: Launch; bids: MyBid[]; wallet: Connected; onDone: () => void }) {
  // Shared with the sale page: while a decryption runs the button says so and cannot ask for a second signature.
  const { clear, reading, error, reveal, hidden } = useReveal(launch.sale, bids, wallet);
  const [held, setHeld] = useState<{ vouchers: bigint; tokens: bigint; spent: boolean }>({ vouchers: 0n, tokens: 0n, spent: false });
  const [leftover, setLeftover] = useState(false);
  const { task, run, running } = useTask();
  const { sale, address } = launch;
  const refunding = launch.stage === 2;
  const settled = sale.phase === Phase.Settled;
  const over = settled || sale.phase === Phase.Failed;
  const unclaimed = bids.filter((b) => !b.claimed);
  // Only known once the bidder has shown their bids: redeeming nothing would cost gas and end in a revert.
  const wonNothing = held.vouchers === 0n && bids.every((b) => clear[b.tokens] === 0n);

  const balances = useCallback(async () => {
    const of = (token: Address) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.address] });
    const vouchers = await of(launch.voucher);
    // Unwrapped vouchers that have left the wallet (redeemed, or sent elsewhere) stay gone after a reload, so redeeming
    // is not offered a second time.
    const spent = vouchers === 0n && await isEmptied(sale.confidentialToken, wallet.address, await balanceHandle(sale.confidentialToken, wallet.address));
    setHeld({ vouchers, tokens: launch.stage === 1 ? await of(launch.token) : 0n, spent });
    setLeftover(await hasLeftover(wallet.address));
  }, [launch, wallet]);
  useEffect(() => void balances().catch(() => undefined), [balances]);

  const claim = async () => {
    await run('claim', unclaimed.map((b) => [`Claim bid ${Number(b.id) + 1}`, () =>
      write(wallet, { address: sale.address, abi: saleAbi, functionName: 'claim', args: [b.id] })]));
    onDone();
  };

  const redeem = async () => {
    const token = { address: sale.confidentialToken, abi: wrapperAbi } as const;
    let request: Hex;
    let amount: bigint;
    const steps: Actions = [
      ['Unwrap the vouchers (this makes the amount public)', async () => {
        const { id, tx } = await requestUnwrap(token.address, wallet.address, sale.closesAt, async () => {
          const balance = await publicClient.readContract({ ...token, functionName: 'confidentialBalanceOf', args: [wallet.address] });
          return write(wallet, { ...token, functionName: 'unwrap', args: [wallet.address, wallet.address, balance] });
        });
        request = id;
        if (tx) await rememberEmptied(token.address, wallet.address, id);
        return tx;
      }],
      ['Receive the plain vouchers', () => finishUnwrap(wallet, token.address, wallet.address, request)],
      ['Allow the Launcher to take them', async () => {
        amount = await publicClient.readContract({ address: launch.voucher, abi: erc20Abi, functionName: 'balanceOf', args: [wallet.address] });
        return write(wallet, { address: launch.voucher, abi: erc20Abi, functionName: 'approve', args: [address, amount] });
      }],
      [refunding ? 'Redeem for your share of the WBNB' : 'Redeem 1:1 for the Flap token', () => write(wallet, { address, abi: launcherAbi, functionName: 'redeem', args: [amount] })],
    ];
    // After an earlier try got the vouchers out, only the last two steps are left: unwrapping zero would cost gas.
    await run('redeem', async () => (
      await isEmptied(token.address, wallet.address, await balanceHandle(token.address, wallet.address)) ? steps.slice(2) : steps
    ));
    await balances();
    onDone();
  };

  const cell = (h: Hex, f: (v: bigint) => string) =>
    BigInt(h) === 0n ? <td>–</td> : clear[h] === undefined ? <td><span className="redacted" aria-label="Sealed" /></td> : <td className="mono">{f(clear[h])}</td>;
  const whole = (v: bigint) => Number(formatUnits(v, 18)).toLocaleString('en-US');

  return (
    <section className="panel wide" id="mine">
      <div className="panel-head">
        <h2>Your bids</h2>
        {hidden && <button className="secondary" onClick={reveal} disabled={reading}>{reading ? 'Decrypting…' : 'Show my bids'}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="scroll">
        <table>
          <thead><tr><th>Bid</th><th>Limit per lot (BNB)</th><th>Budget (BNB)</th><th>Spent (BNB)</th><th>Vouchers received</th><th>Status</th></tr></thead>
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
      {held.tokens > 0n && <p className="banner done"><b>You hold {whole(held.tokens)} tokens</b> from {isLocal ? 'the stand-in launch' : 'this launch'}.</p>}
      {refunding && held.spent && <p className="banner done">No vouchers from this sale are left in this wallet, so it has nothing more to redeem.</p>}
      {launch.stage !== 0 && wonNothing && <p className="fine">Your bids won no vouchers, so there is nothing to redeem.</p>}
      <div className="actions">
        {over && unclaimed.length > 0 && <button onClick={claim} disabled={running}>{settled ? 'Claim vouchers and refund' : 'Claim my refund'}</button>}
        {launch.stage === 1 && unclaimed.length === 0 && held.tokens === 0n && !held.spent && !wonNothing && <button onClick={redeem} disabled={running}>Redeem for the token</button>}
        {refunding && unclaimed.length === 0 && !held.spent && !wonNothing && <button onClick={redeem} disabled={running}>Redeem vouchers for WBNB</button>}
        {leftover && (
          <button className="secondary" disabled={running} onClick={() => void unwrapLeftover(wallet, run).then(balances)}>
            Unwrap leftover confidential WBNB
          </button>
        )}
      </div>
      <TaskView task={task} />
    </section>
  );
}
