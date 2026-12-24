# Sotto and OpenFour on BSC testnet

[`scripts/openfour-testnet.mjs`](../scripts/openfour-testnet.mjs) runs one sealed round and one OpenFour launch end to
end. It deploys **our own copy** of OpenFour's Core and Registry with OpenFour's
[fork tool](https://github.com/four-meme-community/openfour-docs/tree/079a45e/developer/fork-deploy). The copy is **not
registered with OpenFour**, and OpenFour has not reviewed it.

**Status: rehearsed on a local fork only.** It has not been run on the public testnet. The rehearsal is in
[`evidence/openfour-testnet-rehearsal.json`](evidence/openfour-testnet-rehearsal.json); a public run writes
`evidence/openfour-testnet.json`.

## Run it

```bash
npm ci && npm --prefix web ci && npm run compile
node scripts/openfour-testnet.mjs --fork          # rehearsal: no keys, no funds, nothing public
node scripts/openfour-testnet.mjs --fork --keys   # rehearsal of the key and funding path too
node scripts/openfour-testnet.mjs --check         # public testnet: balances, sends nothing
node scripts/openfour-testnet.mjs                 # public testnet
```

The public run needs Node, git, and 60 million gas worth of tBNB on the deployer in `.secrets/wallets.json` (0.006 tBNB
at a gas price of 0.1 gwei; the script reads the current price). It takes the bidding window plus however long Zama needs
to decrypt, so run it where it will not be cut off. On its first run (also with `--check`) it writes a throwaway operator key to `.secrets/openfour-operator.json`,
sends the operator its float, and derives the three bidder keys from it. OpenFour's fork tool is given only the operator
key. Without `.secrets/wallets.json`, send the float to the printed operator address by hand. Do not run it while
another script is sending from the same deployer.

## What happens

| Step | Acceptance |
| --- | --- |
| Deploy our copy of OpenFour with its fork tool | Core and Registry owned by the operator |
| Register the `SottoCurveModule` already on testnet and a new `SottoPresetValidator`; add a preset (Bonding V1 with our curve) | The script first checks the module's code against this repository, immutables aside |
| Open a new sealed sale in USDC, create the OpenFour token priced by it | The declared raise is the top of the ladder |
| Buy before settlement | Sent with a fixed gas limit so it is **mined and reverts**; the reason is recorded from an `eth_call` (`CoreErrCurveRejected`) |
| Three sealed bids, close, decrypt, finalize | Certificate 2 USDC per 1M tokens |
| Buy 10M tokens, then the rest | Selling back is refused (`eth_call`) |
| Migration to PancakeSwap | Pool opening price equals the certified price exactly: 196 USDC against 98M tokens |

The bidders and the only buyer are the script's own throwaway accounts, with test tokens anyone can mint: the run shows
that the steps work, not that there is demand.

The quote asset is the sale's own pay token, Zama's test USDC, which has 6 decimals. The ladder uses whole USDC per 1M
tokens so that one token costs a whole number of USDC units; otherwise the module rounds the price up.

## If it stops

Run the same command again. Each transaction is signed and its hash saved before it is sent, so a second run looks for
that transaction, sends the same one again if the network lost it, and then carries on. It is never signed twice while the
first can still be mined. One with the wrong outcome is moved to `failed` and replaced. The signed copies are in `cache/`;
keep that directory, `.secrets/` and the evidence file until the run is finished.

- **Decryption.** Zama's testnet gateway can be slow. The script gives up after `--wait` minutes (default 30) with exit
  code 2; run it again later. An unsettled sale can be voided 7 days after it closes.
- **Fewer than three bids before the deadline.** Run again with `--new-sale` and a larger `--minutes` (default 20). The
  replaced sale stays in the evidence under `abandonedSales`. The flag is ignored while the current sale can still be
  completed, so repeating the command does not open sale after sale.
- **Deploying the copy is slow.** OpenFour's fork tool pays 0.05 gwei, below what the node suggests. Such transactions
  do get mined on the testnet, but not by every validator, so allow some minutes for its 26 transactions.
- **The fork tool stops halfway.** It cannot resume, so the next run deploys a new copy (about 8M gas).

## Gas

Measured in the fork rehearsal, except `finalize`, where the fork skips the signature check: the public figure is from
[the full sale on testnet](evidence/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E.json). `close` matched that sale exactly.
The public run will differ somewhat.

| Step | Gas |
| --- | --- |
| OpenFour copy, 26 transactions (the tool pays 0.05 gwei) | 8,040,000 |
| Register module, deploy validator, register preset | 1,553,000 |
| Open sealed sale | 2,928,000 |
| Mint and approve USDC for the public round | 82,000 to 99,000 |
| Create OpenFour token | 3,066,000 |
| Refused early buy | 159,000 |
| Each bidder: mint, approve, shield, authorise, bid | 2,004,000 to 2,237,000 |
| Close | 1,033,000 |
| Finalize (public) | about 1,167,000 |
| First buy | 677,000 |
| Last buy, with migration | 2,754,000 |
| **All** | **about 27.7 million, 0.0028 tBNB at 0.1 gwei** |

The float of 0.006 tBNB covers the operator and three bidder floats of 0.0005 tBNB with room to redeploy. What is left
stays in those throwaway accounts.

## Interruptions tried on a fork

With `--keys`, on a local fork that stayed up between runs:

| Interruption | Next run |
| --- | --- |
| Killed after sending `launch`, and the node dropped the transaction | Sent the same transaction again, same hash |
| Killed while a transfer was pending, which was mined later | Found the receipt and carried on |
| Status, gas and block of three finished steps removed from the state file | Filled in again from the chain |
| Deadline passed with one bid of three | Stopped with an error; `--new-sale` opened a second sale and completed it |
| `--new-sale` repeated after that sale had closed with all bids | Ignored, and the same sale was completed |

## What the rehearsal does not show

- **Settlement is simulated on the fork.** Zama's gateway cannot see a local fork, so the script swaps the KMSVerifier's
  code for a stub for the one `finalize` call and types in the certificate of the known bids. The bids are encrypted by
  the live relayer and the sale computes its demand handles as usual, but nothing checks that the typed certificate
  matches them. [`openfour-fork.mjs`](OPENFOUR.md) replays a real `finalize` with its KMS signatures instead.
- The public round sells a different token from the sealed one, as described in [OPENFOUR.md](OPENFOUR.md).
- Only Bonding V1 with an ERC-20 quote and no premium is run.
