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

Creation parameters: `(address sale, uint8 quoteDecimals, uint16 premiumBps)`.

## Not done yet

- OpenFour Core is closed source, so the module is tested against the published interfaces only. The next milestone is
  to register it on a forked testnet Registry with OpenFour's fork tool.
- Today the sealed round and the OpenFour round use separate token contracts: OpenFour's Core mints its own token. A
  custom OpenFour token module could mint the sealed share straight into a Sotto sale, so that both rounds sell the
  same token.

## Why it helps a memecoin launch

Bonding curves reward whoever trades first. In a sealed round, speed is worth nothing: bids are unreadable, and the
first and last bidder pay the same price. Four.meme gets a launch format that bots cannot snipe, and creators get a
real price before public trading starts.
