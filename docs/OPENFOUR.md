# Sotto and OpenFour

OpenFour splits a launch into modules that its Core calls: token, vault, curve, trade, migrate and custom data. Sotto
adds a sealed price-discovery round in front of the public round.

```mermaid
sequenceDiagram
  participant B as Bidders
  participant S as SottoSale
  participant M as SottoCurveModule
  participant C as OpenFourCore
  B->>S: sealed bids
  C->>M: evaluate()
  M-->>C: not executable, "Sealed round not settled"
  Note over S: deadline, close(), finalize()
  C->>M: evaluate()
  M->>S: certificate()
  M-->>C: executable at the certified price
```

## Working now

`contracts/openfour/SottoCurveModule.sol` implements `IOpenFourCurveModule` and `IOpenFourModuleSchema`:

- It is cloned and initialised per token, like OpenFour's own modules, and accepts only sales from the Sotto factory.
- Before settlement, `evaluate()` returns `executable = false` with a reason instead of reverting.
- After settlement, it prices buys at the clearing price plus an optional premium. Rounding is always up, so the public
  round never sells below the price sealed bidders paid.
- It exposes `moduleEncodeSchema()`, so OpenFour front ends can build the creation form.
- Its tag is `module.curve.sotto_clearing`. It holds no funds and no trade history.

Creation parameters: `(address sale, uint8 quoteDecimals, uint16 premiumBps)`. The quote asset must be the same currency as
the sealed round's pay token; the module converts decimals, not currencies.

## Run against OpenFour Core on a local fork

```bash
npm ci && npm run compile && npm run openfour:fork      # a few minutes, no keys, no funds
```

It needs git and a BSC testnet RPC that serves old state. The default public one usually does; if it errors, run it again
or set `FORK_URL`.

[`scripts/openfour-fork.mjs`](../scripts/openfour-fork.mjs) forks BSC testnet one block before the README's sale was
settled. It uses OpenFour's own
[fork tool](https://github.com/four-meme-community/openfour-docs/tree/079a45e/developer/fork-deploy) to create a private
proxy set around the Core and Registry implementations on testnet, registers the deployed `SottoCurveModule` there, and
adds a preset: OpenFour's Bonding V1 with our curve and our validator. **This table is from a local fork.** The same steps
later ran on BSC testnet on our own copy ([OPENFOUR-TESTNET.md](OPENFOUR-TESTNET.md)). **The preset is not registered
with OpenFour.** The last fork run is in
[`evidence/openfour-fork.json`](evidence/openfour-fork.json).

| Step, through OpenFour Core | Result |
| --- | --- |
| Create a token while the sealed sale is unsettled | Created |
| Buy | Refused: `CoreErrCurveRejected`. The module's reason is "Sealed round not settled" |
| Settle the sale by replaying its real `finalize()` call, KMS signatures included | Settled at 2 USDC per 1M tokens |
| Buy 10M tokens | 20 paid to the vault plus a 0.1 fee |
| Sell back | Refused: the curve is buy-only |
| Buy out the 100M on sale | Sold out, 200 raised |
| Migration by OpenFour's Bonding V1 module | Migrated in the same transaction |
| Pool opening price | 0.000002 per token, the certified price |

Three things the run showed:

- **The preset needs its own validator.** With Bonding V1's validator, creating the token was rejected with
  "raiseAmount mismatch".
  [`SottoPresetValidator`](../contracts/openfour/SottoPresetValidator.sol) requires the declared raise to match the
  certified price, or the top of the ladder while the sale is unsettled. The sale above declared 400, raised 200 and
  still migrated.
- **The liquidity reserve sets the opening price.** Supply beyond the sale goes into the pool with the raise less a 2%
  fee. The run keeps 98M tokens for 100M on sale, which matches the certified price. In a run with 25M the pool
  opened at 0.00000784, 3.9 times higher. The validator does not enforce this ratio.
- **The two rounds still sell different tokens.** OpenFour's standard token module puts the whole supply in its vault
  and none with the creator, so there is nothing to seal before the public round. Tokens bought there can be put into a
  new sale with `sellExisting` (the run opens one, but cannot settle it, because the fork has no Zama service).

## Public testnet run

[OPENFOUR-TESTNET.md](OPENFOUR-TESTNET.md) has a resumable script for the same flow on BSC testnet with our own copy of
OpenFour. It was rehearsed on a local fork, with simulated settlement, and then run on the public testnet
([every transaction](evidence/openfour-testnet.json)).

## Not done yet

- Registration on OpenFour itself, which is done by OpenFour.
- A custom OpenFour token module that mints the sealed share straight into a Sotto sale, so that both rounds sell the
  same token.
- Only the Bonding V1 slots with an ERC-20 quote were tried. Native BNB, the tax presets and the premium parameter were
  not run against Core.

## Why it helps a memecoin launch

Bonding curves reward whoever trades first. In a sealed round, speed is worth nothing: bids are unreadable, and the
first and last bidder pay the same price. Four.meme gets a price-discovery round that bots cannot snipe, and creators get
a real price before public trading starts. The public round that follows sells at that fixed price, first come, first
served, so bots can still race for it.
