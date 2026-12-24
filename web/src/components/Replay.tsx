import type { ReactNode } from 'react';

import { addressUrl, txUrl } from '../lib/chain.ts';
import { short, tokens, usd } from '../lib/format.ts';
import data from '../replay.json';
import { Revealed } from './Revealed.tsx';

// Recorded from BSC testnet by scripts/replay-data.mjs. This page reads nothing from the chain and sends nothing.
const ladder = data.ladder.map(BigInt);
const lots = BigInt(data.lots);
const c = data.certificate;
const sale = {
  bidCount: data.bids.length,
  ladder,
  lots,
  certificate: { rung: c.rung, demandAt: BigInt(c.demandAt), demandAbove: BigInt(c.demandAbove) },
};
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

export function Replay() {
  return (
    <div className="replay">
      <section className="sale-head">
        <p className="back"><a href="#/">All sales</a></p>
        <h1>A real sale, step by step</h1>
        <p className="banner">
          <b>This is a replay</b> of a sale that settled on BSC testnet on {new Date(data.open.time * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.
          The data below was recorded from the chain. No wallet is needed and this page sends nothing. The transaction
          links open BscScan.
        </p>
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
                <dt>Limit price</dt><dd className="mono handles">{b.sealed.rung}</dd>
                <dt>Budget</dt><dd className="mono handles">{b.sealed.budget}</dd>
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
                <dt>Spent</dt><dd className="mono handles">{b.claim.spend}</dd>
                <dt>Tokens</dt><dd className="mono handles">{b.claim.tokens}</dd>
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
        <a className="cta" href={`#/sale/${data.sale}`}>Check this sale against the live chain</a>
      </p>
      <p className="fine">That page reads the contract now; press “Run the checks” there. It needs no wallet either.</p>
    </div>
  );
}
