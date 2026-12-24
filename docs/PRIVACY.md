# Privacy model

## Goal

A bidder should be able to state their true limit price and budget without anyone learning it: not other bidders, not
bots, not the issuer, and not after the sale.

## Access rules in the contract

| Encrypted value | Access granted to | Where |
| --- | --- | --- |
| Bid rung and budget | Sale contract, bidder | `bid()` |
| Spend and tokens received | Sale contract, bidder | `claim()` |
| Demand curve, one value per rung | Sale contract only | `bid()` |
| Clearing rung, demand at it, demand above it | Public | `close()` |
| Any of a bidder's own values | A viewer the bidder names. Permanent | `grantView()` |

`grantView()` covers the values that exist when it is called. Spend and tokens received are created by `claim()`, so a
grant made before that has to be repeated to include them. The sale page shows the auditor's side of a grant, and lists for
each of the latest 20 bids whether the bidder, the issuer, the public or any given address may decrypt it, read from Zama's access contract.
Zama also offers delegation, set by a wallet directly on that contract and not through Sotto: it lends out everything the
wallet may read in a given contract, and the list does not cover it.

The sale contract's own access is not a back door. Contracts can compute on ciphertexts but cannot read them, and no
function opens anything beyond the table above.

## Adversaries

| Adversary | Tries to | Result |
| --- | --- | --- |
| Sniper or copy trader | Read bids from the mempool or chain | Sees ciphertext, the bidder's address and the time |
| Issuer | Peek at demand and extend, cancel or bid accordingly | No access, and no extend or cancel function |
| Bidder | Overstate a budget to move the price | Only money that arrives counts. An unfunded bid is zero |
| Bidder | Use a rung past the ladder to jump the queue | Clamped to the top rung under encryption |
| Someone settling | Submit false certificate values | KMS signatures are tied to the stored handles |
| Someone settling | Replay another sale's proof | Fails: the handles differ |
| Observer | Tell winners from losers by their claims | Same calls and same transfers for both |
| Hostile token on sale | Block transfers to trap refunds | Voiding and refunds never touch that token |

## What still leaks

1. **Participation.** Addresses, bid times and the number of bids are public.
2. **Shielding.** Wrapping USDC is public. Shielding 250 USDC right before bidding suggests a 250 USDC budget. The app
   offers round amounts and says so. Unwrapping after a sale leaks in the same way: a claim does
   not show who won, but unwrapping sale tokens can.
3. **Small groups.** The certificate contains two sums. With one bid above the clearing rung, `D[k+1]` is that bid's
   budget. With few bids, outsiders can narrow things down, and bidders who pool what they know can do more.
4. **Failed sales.** The three numbers are public even if the minimum raise is missed and everyone is refunded. If there
   was only one bid, they show its budget.
5. **Network data.** The RPC node and the relayer see IP addresses.

## How much three numbers give away

The number that matters is how many bids there are. For one settled sale the app spells it out under "What this sale
revealed" (`web/src/lib/leak.ts`):

- **One bid.** The totals are that bid. Its budget is public. Its limit price is public exactly if the budget covers the
  supply at that price, known as "this rung or higher" if it covered a lower rung only, and hidden if the sale did not
  sell out.
- **Two or more.** An outsider learns group totals: all bids with a limit exactly at the clearing price, and all bids
  above it. Nothing says how many bids are in a group.

`npm run leakage` measures this on the reference model: 20,000 random settled sales per row, seed 20261223, 8 rungs,
limits uniform over the rungs, a full sale costing 1,000 to 8,000 and budgets uniform from 1 to 16,000 divided by the
number of bids. The middle column is what is true but invisible from outside. The last two are a worst case in which all
other bidders share their own bids to work out the remaining one.

| Bids | A public total is one bid's budget | Others pooling: budget of the last bid | ... and its exact limit |
| --- | --- | --- | --- |
| 1 | 100.0% | 100.0% | 71.7% |
| 2 | 79.4% | 78.5% | 39.1% |
| 3 | 72.3% | 73.6% | 30.5% |
| 5 | 57.4% | 69.1% | 23.0% |
| 10 | 33.0% | 65.6% | 17.2% |
| 20 | 13.5% | 63.9% | 14.8% |

These are properties of this random model, not of real markets. The lesson does not depend on the exact figures: a sale
with very few bids is not private, and more bidders do not protect the last one against all the others combined. A
minimum number of bids would have to be enforced by a new sale contract; the deployed one does not have it.

## Trust

- **Zama Protocol.** Confidentiality depends on the KMS threshold assumption, and correctness on the coprocessor
  network. Sotto adds no trusted party of its own: no admin key, keeper or server.
- **What the certificate checks.** The three numbers let anyone confirm that the contract applied its pricing and
  allocation rule to them. They are not an independent proof that the numbers are the true sums of the bids: they come
  from the same encrypted computation and the same KMS signatures, so that rests on the Zama Protocol.
- **Liveness.** If decryption is unavailable for 7 days after the deadline, anyone can void the sale and all budgets
  can be refunded. Refunds need no decryption.
- **The web page.** A malicious copy of the site could read inputs before encryption. Decryption permits and their keys
  stay in memory and are gone when the tab closes.
