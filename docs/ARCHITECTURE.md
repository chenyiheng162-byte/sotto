# Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Web app] --> SDK["@zama-fhe/sdk<br/>encrypts rung and budget"]
  end
  subgraph BSC["BNB Smart Chain"]
    F[SottoFactory] -- clones --> S[SottoSale]
    F -- creates --> T[LaunchToken ERC-20]
    WF[ConfidentialWrapperFactory] -- creates --> W["cTOKEN (ERC-7984)"]
    S -- pulls budgets, pays refunds --> C["cUSDC (ERC-7984)"]
    S -- wraps what sold --> W
    M[SottoCurveModule] -. reads certified price .-> S
  end
  subgraph Zama
    R[Relayer] --- K[KMS threshold network]
    X[FHE coprocessors]
  end
  SDK -- ciphertext and proof --> R
  UI -- transactions --> S
  S -- symbolic FHE operations --> X
  K -- signed certificate --> UI
```

## Contracts

| Contract | Role | Privileged roles |
| --- | --- | --- |
| `SottoFactory` | Creates tokens and sales, lists sales | None |
| `SottoSale` | One sale: escrow, demand curve, clearing, claims | None |
| `LaunchToken` | Fixed-supply ERC-20 | None |
| `ConfidentialWrapper` | OpenZeppelin ERC-7984 wrapper, one per ERC-20 | None |
| `SottoCurveModule` | OpenFour curve priced by a settled sale | None |

Each sale is a minimal-proxy clone. An ERC-7984 transfer that cannot be paid moves zero instead of reverting, so a
shortfall would be silent. Keeping each sale's funds in its own contract stops one sale from draining another.

## Phases

```mermaid
stateDiagram-v2
  [*] --> Bidding
  Bidding --> Clearing: close(), after the deadline
  Bidding --> Failed: close() with no bids
  Clearing --> Settled: finalize() with a signed certificate
  Clearing --> Failed: raise below the minimum
  Bidding --> Failed: voidStale(), 7 days after the deadline
  Clearing --> Failed: voidStale(), 7 days after the deadline
```

Every transition can be triggered by anyone. The issuer has no special power after opening a sale.

## Clearing under encryption

`demand[k]` is the encrypted sum of budgets whose limit is rung `k` or higher. One bid updates it with, per rung, one
comparison, one select and one addition.

Budgets are denominated in the pay token, not in tokens. That avoids multiplying two encrypted numbers: demand covers
the supply at rung `k` when `demand[k] ≥ lots × ladder[k]`, and the right side is public.

As `k` rises, `demand[k]` can only fall and the target can only rise. So the comparison changes from true to false at
most once, and one pass over the ladder finds the last true rung. `close()` returns fresh ciphertexts for the rung and
the two demand values. The original curve handles are never opened.

## Allocation

With target `R = lots × p[k]`, `A = D[k+1]` (strictly above) and `D = D[k]`:

| Case | Above `k` | At `k` | Below `k` |
| --- | --- | --- | --- |
| `D < R` (undersubscribed, `k = 0`) | full | full | – |
| `A < R ≤ D` | full | `budget × (R − A) / (D − A)` | 0 |
| `A ≥ R` | `budget × R / A` | 0 | 0 |

The third case is easy to miss. With a discrete ladder, bidders above `k` can oversubscribe the sale at `p[k]` without
covering it at `p[k+1]`.

Tokens received are `spend × lotUnits / price`. The divisors are public by then, so `FHE.mulDiv` with a plaintext
divisor is enough.

## Rounding and solvency

All divisions round down, so bidders together spend up to one base unit per bid less than `R`. The issuer is therefore
paid `R` minus one unit per bid. Without that reserve, the last refund could exceed the balance and silently move zero.
Once every bid is claimed, `sweepDust()` sends the remainder to the issuer.

## Testing

- `test/model.ts` is a reference implementation written from the rules above. Fixed cases and 25 random sales compare
  every payout, the issuer's proceeds and the token supply with it, to the last unit.
- Attack tests cover forged and replayed certificates, stolen input proofs, unfunded bids, out-of-range rungs, double
  claims, calls in the wrong phase, and a hostile token that blocks transfers.
- `npm run simulate:testnet` runs deployment and a bid encrypted by the live relayer against real BSC testnet state.
