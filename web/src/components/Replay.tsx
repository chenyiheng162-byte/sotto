import { useState, type ReactNode } from 'react';

import { addressUrl, txUrl } from '../lib/chain.ts';
import { short, tokens, usd } from '../lib/format.ts';
import { loadSale } from '../lib/sale.ts';
import data from '../replay.json';
import { Audit } from './Audit.tsx';
import { Revealed } from './Revealed.tsx';

// Recorded from BSC testnet by scripts/replay-data.mjs. The page reads nothing until “Run the checks” is pressed, and
// sends no transaction.
const ladder = data.ladder.map(BigInt);
const lots = BigInt(data.lots);
const c = data.certificate;
const sale = {
  bidCount: data.bids.length,
  ladder,
  lots,
  certificate: { rung: c.rung, demandAt: BigInt(c.demandAt), demandAbove: BigInt(c.demandAbove) },
};
const shown = sale.certificate;
const load = () => loadSale(data.sale as `0x${string}`);
const price = (rung: number) => usd(ladder[rung]!);
/** What it takes to sell every lot at this rung. */
const toSellAll = (rung: number) => usd(lots * ladder[rung]!);
const clock = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(11, 19)} UTC`;

function Tx({ hash, children }: { hash: string; children: ReactNode }) {
  return <a href={txUrl(hash)} target="_blank" rel="noreferrer">{children}</a>;
}

function Bidder({ address }: { address: string }) {
  return <a className="mono" href={addressUrl(address)} target="_blank" rel="noreferrer">{short(address)}</a>;
}

/** An encrypted value's 32-byte handle: folded to both ends, opens on click, copies whole. */
function Handle({ value, name }: { value: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard access: show the whole value so it can be selected by hand.
      setOpen(true);
    }
  };
  return (
    <span className="handle">
      <button type="button" className="quiet mono" aria-expanded={open} title="Show or hide the whole handle" onClick={() => setOpen(!open)}>
        {open ? value : `${value.slice(0, 10)}…${value.slice(-6)}`}
      </button>
      <button type="button" className="quiet" aria-label={`Copy the handle of ${name}`} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
    </span>
  );
}

export function Replay() {
  return (
    <div className="replay">
      <section className="sale-head">
        <p className="back"><a href="#/">All sales</a></p>
        <h1>A real sale, step by step</h1>
        <p className="banner">
          <b>This is a replay</b> of a sale that settled on BSC testnet on {new Date(data.open.time * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.
          The data below was recorded from the chain. No wallet is needed and this page sends no transaction; you can
          check the certificate against the live chain in step 3. The transaction links open BscScan.
        </p>
        <button type="button" className="secondary" onClick={() => {
          const check = document.getElementById('check');
          check?.focus({ preventScroll: true });
          check?.scrollIntoView({ block: 'start' });
        }}>
          Go to the live check
        </button>
        <p className="summary">
          {tokens(lots * BigInt(data.lotUnits))} test tokens in {data.lots} lots, prices from {price(0)} to{' '}
          {price(ladder.length - 1)} test USDC per lot. We ran it ourselves: a script played the issuer and all{' '}
          {data.bids.length} bidders, each from its own wallet. <Tx hash={data.open.tx}>Sale opened</Tx>.
        </p>
      </section>

      <ol className="steps">
        <li className="panel">
          <h2>1. Sealed bids</h2>
          <p>
            Each bidder sent a limit price and a budget, both encrypted before leaving their machine. In the
            transaction they appear only as two handles that point to ciphertexts, next to a proof about the encrypted
            input. Both handles are in its input data. Beforehand, each bidder converted the same round 1,000
            test USDC into confidential USDC, so that public amount says nothing about the bid.
          </p>
          {data.bids.map((b, i) => (
            <div className="sealed-result" key={b.sealed.tx}>
              <p><b>Bid {i + 1}</b> from <Bidder address={b.bidder} /> at {clock(b.sealed.time)}</p>
              <dl>
                <dt>Limit price</dt><dd className="handles"><Handle value={b.sealed.rung} name={`bid ${i + 1}’s limit price`} /></dd>
                <dt>Budget</dt><dd className="handles"><Handle value={b.sealed.budget} name={`bid ${i + 1}’s budget`} /></dd>
              </dl>
              <p className="fine"><Tx hash={b.sealed.tx}>Bid transaction</Tx> · <Tx hash={b.shield}>the 1,000 USDC conversion</Tx></p>
            </div>
          ))}
        </li>
        <li className="panel">
          <h2>2. Close</h2>
          <p>
            At {clock(data.closesAt)} bidding ended. Anyone can then call <span className="mono">close()</span>: the contract
            finds the clearing price while every bid stays encrypted, and marks three numbers to be decrypted.
          </p>
          <p><Tx hash={data.close.tx}>Close transaction</Tx>, {clock(data.close.time)}</p>
        </li>
        <li className="panel">
          <h2>3. Certificate</h2>
          <p>
            The Zama key-management network signed the three decrypted numbers, and the contract checked the signatures
            and the pricing rule before settling.
          </p>
          <dl className="facts">
            <div><dt>Price per lot</dt><dd>{usd(BigInt(c.price))} USDC</dd></div>
            <div><dt>Demand at {price(c.rung)} or higher</dt><dd>{usd(sale.certificate.demandAt)} USDC</dd></div>
            <div><dt>Demand above {price(c.rung)}</dt><dd>{usd(sale.certificate.demandAbove)} USDC</dd></div>
            <div><dt>Raised</dt><dd>{usd(BigInt(c.raised))} USDC</dd></div>
          </dl>
          <p>
            Why {price(c.rung)}? Selling all {data.lots} lots at that price takes {toSellAll(c.rung)} USDC, and the bids
            that accept it add up to {usd(sale.certificate.demandAt)}. One step higher, at {price(c.rung + 1)}, it would
            take {toSellAll(c.rung + 1)}, and the bids add up to only {usd(sale.certificate.demandAbove)}. So this is the
            highest price that sells everything.
          </p>
          <p><Tx hash={data.finalize.tx}>Settlement transaction</Tx>, {clock(data.finalize.time)}</p>
          <h3 id="check" tabIndex={-1}>Check it now</h3>
          <Audit load={load} shown={shown} />
        </li>
        <li className="panel">
          <h2>4. Claim</h2>
          <p>
            Every bid is claimed the same way, winner or not: two encrypted transfers, tokens and a refund. The amounts
            stay as handles, so a claim does not show who won. Anyone can trigger a claim and it always pays the bidder:
            here the issuer’s account sent all {data.bids.length}, so BscScan shows that account as the sender.
          </p>
          {data.bids.map((b, i) => (
            <div className="sealed-result" key={b.claim.tx}>
              <p><b>Bid {i + 1}</b>, <Bidder address={b.bidder} /></p>
              <dl>
                <dt>Spent</dt><dd className="handles"><Handle value={b.claim.spend} name={`bid ${i + 1}’s amount spent`} /></dd>
                <dt>Tokens</dt><dd className="handles"><Handle value={b.claim.tokens} name={`bid ${i + 1}’s token amount`} /></dd>
              </dl>
              <p className="fine"><Tx hash={b.claim.tx}>Claim transaction</Tx></p>
            </div>
          ))}
        </li>
      </ol>

      <Revealed sale={sale} />

      <section className="panel wide" aria-labelledby="after-title">
        <h2 id="after-title">Published afterwards</h2>
        <p>
          The sale made public only the totals above, not the list below. These were our own test
          bids, and we published the plain values after the sale so that you can see how the price came out. In a real sale
          only the bidder, or someone the bidder names, can decrypt a bid.
        </p>
        <ul>
          {data.bids.map((b, i) => (
            <li key={b.name}>
              Bid {i + 1} ({b.name}): limit {price(b.published.rung)}, budget {b.published.budget} USDC, spent{' '}
              {b.published.spend} USDC for {Number(b.published.tokens).toLocaleString('en-US')} tokens.
            </li>
          ))}
        </ul>
        <p>
          Bids above {price(c.rung)} were filled first. Bids at exactly {price(c.rung)} shared the remaining{' '}
          {usd(BigInt(c.raised) - sale.certificate.demandAbove)} USDC of lots, and every winner paid {price(c.rung)} per lot.
        </p>
      </section>

      <p className="wide">
        This sale ends at the claims. Two other sealed rounds on BSC testnet went on to open a pool:{' '}
        <Tx hash="0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9">through Flap’s Portal</Tx> (priced in Flap’s test dollar) and{' '}
        <Tx hash="0x7dcbaf04944063030a63781df385fa42fd8e2d8b916d77898783875e79bdfa16">through our own, unregistered copy of OpenFour</Tx>.
      </p>

      <p className="wide">
        <a className="cta" href={`#/sale/${data.sale}`}>Open this sale’s live page</a>
      </p>
    </div>
  );
}
