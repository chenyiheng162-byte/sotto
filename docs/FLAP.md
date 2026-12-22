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

## Run it

```bash
npm test               # includes 10 Launcher tests against a stand-in Portal
npm run fork:flap      # the whole flow against Flap's real Portal on a fork of BSC testnet
```

`fork:flap` needs no key and no tBNB, and sends nothing to a public network. It creates a Launcher through the Portal,
places three sealed bids, settles, launches, reads the PancakeSwap pool and redeems a voucher. FHE is Hardhat's local
mock there, because Zama's live network cannot decrypt for a fork. `BSC_TESTNET_RPC` overrides the RPC.

## Status and limits

- **Not deployed to a public network yet**, and not audited.
- **Mainnet needs Flap.** Launcher factories must be audited and enabled by the Flap team. Flap's guide says testnet
  can be tried before that step. A fork runs as chain 31337, where the Portal still asks for it, so `fork:flap`
  sets the factory's enabled flag in the forked state.
- **No web pages yet.** Flap builds its creation form from `launcherDataSchema()`, but bidding and claiming on a
  Launcher's sale are not in the Sotto web app, which only lists cUSDC sales.
- **Flap's creation floor applies.** A raise below it cannot launch and is refunded through `abort()` after 14 days.
  Creators should set `minRaise` above the floor so that small sales fail and refund at once.
- **Supply.** At most 5e14 tokens on sale; the confidential amounts allow about 1.8e13.
- **Dust.** The sale keeps up to 0.000001 BNB per bid against rounding.
- How Flap's Portal behaves when someone pre-creates the DEX pair for a predicted token address was not tested. `launch`
  takes the salt at call time, so a caller can pick another one.

## Deploying to BSC testnet (not done)

1. Get a confidential WBNB wrapper: `ConfidentialWrapperFactory.getOrCreate(0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd)`.
2. Deploy `SottoFactory(cWBNB, wrappers)`, then `SottoLauncherFactory(sottoFactory, WBNB)`. The factory reads Flap's
   Portal and Guardian from the chain ID.
3. Create a Launcher with `Portal.newLauncher(factory, abi.encode(LaunchForm))` on
   `0x000042108465206185A077Edc3F3fd2b49060000`.

Flap's interfaces and base contracts are in `contracts/flap/vendor/`.
