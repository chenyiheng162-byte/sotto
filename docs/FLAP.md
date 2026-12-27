# Sotto and Flap Pool Launch

`SottoLauncher` is a [Flap Pool Launch](https://docs.flap.sh/en/flap/v2/developers/pool-launch/build-on-pool-launch)
Launcher whose raise is a sealed-bid Sotto sale. Bids are encrypted, every winner pays one price, and the raise opens the
token's DEX pool at that price.

```mermaid
sequenceDiagram
  participant Creator
  participant P as Flap Portal
  participant L as SottoLauncher
  participant S as SottoSale
  participant B as Bidders
  Creator->>P: newLauncher(SottoLauncherFactory, form)
  P->>L: factory clones and initializes
  L->>S: open a sale of vouchers, paid in confidential WBNB
  B->>S: sealed bids
  Note over S: deadline, close(), finalize()
  L->>S: unwrapProceeds() (anyone)
  L->>P: launch(salt) (anyone): raise + tokens
  P->>L: initializeDistribution: one token per voucher sold
  B->>S: claim()
  B->>L: redeem vouchers for tokens
```

## Why a voucher

Flap creates the token in the launch transaction itself, and a Sotto sale must hold what it sells before the first bid.
So the sealed round sells a plain ERC-20 voucher. After the launch, `redeem` swaps it 1:1 for the Flap token.

## From raise to pool

- The pool's BNB side is exactly what the sale paid the Launcher, computed from the public certificate. WBNB sent to the
  Launcher by anyone else does not change it.
- The pool's token side is what that BNB buys at the clearing price, rounded down. The pool opens at the certified price.
- The launch mints twice the tokens on sale. Voucher holders get one per voucher sold, the pool gets its side, and the
  rest is burned.
- LP tokens are burned by Flap. The token has a 1% tax on pool buys and sells for 30 days, all of it added to liquidity.

## If something goes wrong

| Case | Result |
| --- | --- |
| The raise is under `minRaise`, or nobody bids | The sale fails and every bid is refunded. No token is created. |
| The sale is not settled 7 days after close | `voidStale()` on the sale refunds every bid. |
| Settled, but no launch 14 days after close (Portal paused, raise under Flap's floor, …) | Anyone calls `abort()`. Vouchers then redeem for WBNB, pro rata. |
| The Flap Guardian needs to stop a launch | `abort()` without waiting. It can only open refunds, not move money. |

Both `launch` and `abort` need the proceeds unwrapped first: `unwrapProceeds()`, then `finalizeUnwrap` on the
confidential WBNB wrapper. Anyone can do both.

## Privacy

Bids are as private as in any Sotto sale ([PRIVACY.md](PRIVACY.md)). Launching adds no new secret to the public side:
the raise already follows from the certificate. Two things to know:

- **Redeeming shows a fill.** A winner unwraps their confidential voucher to redeem it, and that amount is public.
- **Shielding shows an amount.** Turning WBNB into confidential WBNB is public, as with cUSDC.

## Pricing in a quote token

`SottoQuoteLauncherFactory` makes the same Launchers for an ERC-20 the Portal has enabled as a quote token. The Sotto
factory's pay token is the confidential wrapper of that token, bids are placed in it, and the pool is paired with it.

- The quote token must have 18 decimals, the unit the creation form uses. The factory cannot be deployed over any other.
- The factory asks the Portal (`launchQuoteConfig`, `quoteTokenCreationDisabled`) at every Launcher creation.
- At launch the Launcher approves the Portal for exactly the raise and sends no BNB. It accepts no BNB at all.
- Refunds after `abort()` are paid in the quote token.
- `SottoLauncherFactory` is unchanged for BNB: it still refuses any pay token that does not wrap WBNB.

`npm run flap:launch` runs a whole launch on BSC testnet in Flap's test dollar
(`0x190C989D5665a0e404B444b53CAE9AbCfb600157`, open `mint`): raise 3,000 to 12,000, three bids, settlement, launch,
claims and redemption. It saves after every step and can be re-run; if Zama has not decrypted in time it exits with
code 75. It has run on the public testnet (see
[A quote-token launch on BSC testnet](#a-quote-token-launch-on-bsc-testnet)). Before that it was rehearsed on a local fork run as chain 97, with
Flap's Portal, PancakeSwap, Zama's host contracts and real bid encryption, and with **decryption stood in** (a stubbed
KMS signature check): the pool opened at the certified price and both winners redeemed
([output](evidence/flap-quote-rehearsal.txt)).

The script resumes from its record, and the record of our finished run is in this repository. To make your own run, name a
new one: `STATE_FILE=cache/my-launch.json npm run flap:launch`. The rehearsal commands:

```bash
npx hardhat node --config scripts/fork97.config.ts --fork https://bsc-testnet.publicnode.com --chain-id 97 --port 8597
REHEARSE=1 BSC_TESTNET_RPC=http://127.0.0.1:8597 npm run flap:launch
```

The Portal's creation floor depends on the share of supply that goes into the pool. On the fork it was about 1,500 test
dollars for a sold-out sale, and 2,812.5 for a sale that sold 53% (which then could not launch). The script's minimum
raise of 3,000 equals the sold-out target at the floor price, so any sale that settles is sold out and above the floor.

The web app has no quote-token page: its Flap page stays BNB only.

## Run it

```bash
npm test               # includes 16 Launcher tests against a stand-in Portal
npm run flap:simulate  # Flap's real Portal and real Zama encryption, simulated on live BSC testnet state
npm run fork:flap      # against Flap's real Portal on forks of BSC testnet, in two passes
```

`fork:flap` needs no key and no tBNB, and sends nothing to a public network. `BSC_TESTNET_RPC` overrides the RPC.
It is two passes, not one continuous run, because no single chain ID serves both sides:

1. **Chain 31337.** Create a Launcher through the Portal, place three sealed bids, settle and unwrap. FHE is Hardhat's
   local mock, which needs this chain ID; Zama's live network cannot decrypt for a fork. The factory's enabled flag is
   set in the forked state. `launch` then reverts inside Flap's contracts with `UnsupportedChain(31337)`.
2. **Chain 97.** The production factory creates a Launcher through the Portal. The certificate and bid count from pass 1
   are written over its sale ([`SettledSaleStub`](../contracts/mocks/SettledSaleStub.sol)) and the same amount of WBNB
   is sent to it. It launches, the PancakeSwap pool is read, and the vouchers are redeemed. Claim and unwrap are
   confidential steps this fork cannot run, so the sale's address is impersonated to hand over the vouchers.

The [Forks workflow](https://github.com/chenyiheng162-byte/sotto/actions/workflows/forks.yml) runs it on GitHub Actions; its
log shows the output, and [a copy of one run](evidence/flap-fork.txt) is in the repository.

One run on 2026-12-22 (blocks 150003110 and 150003823):

| Check | Result |
| --- | --- |
| Certified raise / pool BNB side | 20 BNB / 19.999997 BNB (one base unit per bid stays in the sale) |
| Opening price / certified price | 20000000000 wei per token / 20000000000 |
| Launch gas | 4,320,182 |
| Vouchers redeemed | 1,000,000,000 for the same number of tokens |
| A 0.001 BNB raise | `LaunchLiquidityTooLow`: worth 0.60 USD on the fork, floor about 1501.50 USD |

## Dry run on live testnet state

`npm run flap:simulate` uses `eth_simulateV1` on a public BSC testnet node. On top of the current block it deploys the
factories, has Flap's real Portal create a Launcher, and places three bids. The live Zama testnet encrypts those bids,
and its deployed contracts check the proofs: with one hex digit of a proof changed, the bid reverts. The clock then moves
past the deadline and the sale closes with three sealed bids. [Output of one run](evidence/flap-simulation.txt).

It is a simulation. No transaction exists, and it stops at `close`, because Zama only decrypts what is really on chain.

## One round on BSC testnet

`npm run flap:testnet` ran on 24 December 2026 with throwaway keys. [Every transaction](evidence/flap-testnet.json).

| Step | Result |
| --- | --- |
| Launcher | Created by Flap's real Portal at [`0x9107…c6a3`](https://testnet.bscscan.com/address/0x91077cb600F63bB3f761E04eC461A03B0b69c6a3) |
| Sealed bids | Three, encrypted by the live Zama testnet |
| Settlement | Closed, decrypted and certified; the Launcher received 0.001997 WBNB |
| Claims | All three bidders claimed |
| Launch | Not sent. Its simulation reverts with `LaunchLiquidityTooLow` (`0xa32ef056`), because the raise is under Flap's floor |

Decryption was not quick: the run was resumed after waiting for Zama's testnet gateway.

## A quote-token launch on BSC testnet

`npm run flap:launch` ran on 25 December 2026 (UTC) with throwaway keys; the three bidders were our own.
[Every transaction](evidence/flap-launch-testnet.json).

| Step | Result | Transaction |
| --- | --- | --- |
| Launcher | Created by Flap's real Portal | [0x7baa9eb2…](https://testnet.bscscan.com/tx/0x7baa9eb2b42d94c0dadfb4de5c293229ec8396653f8eb930b548bd30ac606992) |
| Close | Three sealed bids | [0x27ccff42…](https://testnet.bscscan.com/tx/0x27ccff42fd9f35e9ef6dd91c296b2481abcd041b633755ffc97e298eeb7247e0) |
| Finalize | 6 test dollars per 1M tokens, raise 6,000 | [0x880af3b4…](https://testnet.bscscan.com/tx/0x880af3b49a8567173008b55200f707139223c70134e699b76307d4a5fe1b11a0) |
| Launch | PancakeSwap pool with 5,999.999997 test dollars and 999,999,999.5 tokens | [0x966571ea…](https://testnet.bscscan.com/tx/0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9) |

The pool opened at 0.000006 test dollars per token, the certified price. It holds 0.000003 test dollars less than the
raise because the sale keeps back 0.000001 per bid against rounding. All three bidders claimed; the two winners
redeemed their vouchers for 750M and 250M tokens. Launch gas was 4,612,610.
The test dollar is free to mint, so the run shows that the steps work, not that there is demand.

## Status and limits

- **On BSC testnet: a BNB round up to the launch, a quote-token round through it.** Not audited.
- **Mainnet needs Flap.** Launcher factories must be audited and enabled by the Flap team. Flap's guide says testnet
  can be tried before that step, and on the chain 97 fork the Portal accepted the production factory as it is.
- **A BNB round has not run end to end on one chain.** On BSC testnet it has run up to the claims. A BNB `launch` has
  only run on local forks, with a result carried over from mock encryption. The quote-token round did run end to end.
- **The full web flow is local only.** The Flap launch page (`npm run flap:local`) covers creating, bidding, settling,
  launching, claiming and redeeming on a local chain with a stand-in Portal and mock encryption. The stand-in
  takes any salt; Flap's Portal needs a token address ending in 7777, so the page cannot launch on the real one. On BSC
  testnet anyone can create a Launcher and bid from the page; the recorded round was settled and claimed by script. It offers the refund paths too: voiding a closed round that is still not certified
  after seven days (`voidStale`), aborting the launch fourteen days after bidding closed once the raise has been moved
  (`abort`). It also has **Unwrap leftover confidential WBNB** for money that did not end up in a bid, shown while bidding is
  open and, after that, to a wallet that bid in the round.
- **Flap's creation floor applies.** A raise below it cannot launch and is refunded through `abort()` after 14 days.
  Creators should set `minRaise` above the floor so that small sales fail and refund at once.
- **Supply.** At most 5e14 tokens on sale; the confidential amounts allow about 1.8e13.
- **Dust.** The sale keeps up to 0.000001 BNB per bid against rounding.
- How Flap's Portal behaves when someone pre-creates the DEX pair for a predicted token address was not tested. `launch`
  takes the salt at call time, so a caller can pick another one.

## Deploying to BSC testnet

`npm run flap:testnet` does all of it with the throwaway keys from `npm run wallets`: the three steps below, three sealed
bids under Zama's live network, settlement, the move of the raise to the Launcher, and the claims. It needs about 0.015 tBNB and writes
`docs/evidence/flap-testnet.json`. It also adds the addresses to `web/src/deployments.json`: the next build of the web app
then lets anyone create a Launcher through Flap's real Portal and bid on it. A test raise is far below Flap's creation floor, so `launch` is only simulated there.
`CHAIN=local npm run flap:testnet` rehearses it after `npm run flap:local`.

The steps:

1. Get a confidential WBNB wrapper: `ConfidentialWrapperFactory.getOrCreate(0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd)`.
2. Deploy `SottoFactory(cWBNB, wrappers)`, then `SottoLauncherFactory(sottoFactory, WBNB)`. The factory reads Flap's
   Portal and Guardian from the chain ID.
3. Create a Launcher with `Portal.newLauncher(factory, abi.encode(LaunchForm))` on
   `0x000042108465206185A077Edc3F3fd2b49060000`.

Flap's interfaces and base contracts are in `contracts/flap/vendor/`.
