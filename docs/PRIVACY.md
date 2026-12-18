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
   offers round amounts and says so. Unwrapping after a sale leaks in the same way.
3. **Small groups.** The certificate contains two sums. With one bid above the clearing rung, `D[k+1]` is that bid's
   budget. With few bids, outsiders can narrow things down, and bidders who pool what they know can do more.
4. **Failed sales.** The demand at the reserve price is public even if the minimum raise is missed.
5. **Network data.** The RPC node and the relayer see IP addresses.

## Trust

- **Zama Protocol.** Confidentiality depends on the KMS threshold assumption, and correctness on the coprocessor
  network. Sotto adds no trusted party of its own: no admin key, keeper or server.
- **Liveness.** If decryption is unavailable for 7 days after the deadline, anyone can void the sale and all budgets
  can be refunded. Refunds need no decryption.
- **The web page.** A malicious copy of the site could read inputs before encryption. Decryption permits and their keys
  stay in memory and are gone when the tab closes.
