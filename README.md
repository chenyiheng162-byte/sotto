# Sotto

**Sealed-bid token launches on BNB Chain. Everyone who wins pays one price, and bids stay encrypted after the sale.**

Token launches leak intent. Public bids show bots what others will pay, so launches get sniped, copied and
front-run. Commit–reveal auctions hide bids only until the reveal, then publish all of them, losers included.

In Sotto, a bid is a limit price and a budget, **both** encrypted in the browser with the
[Zama Protocol](https://docs.zama.org/protocol), so no bid ever goes on a public price book. The contract adds up the
demand curve while it is encrypted, finds the clearing price under encryption, and then opens exactly three numbers,
from which anyone can check the pricing rule. The sale never opens anything else in public. With few bidders, those
numbers can reveal one bidder's budget ([how often](docs/PRIVACY.md#how-much-three-numbers-give-away)).

**[Try it on BSC testnet](https://chenyiheng162-byte.github.io/sotto/)** or
**[watch the demo](https://chenyiheng162-byte.github.io/sotto/demo.mp4)** (under 3 minutes, silent, with captions). You need a little tBNB for gas; the test USDC is free in the app.
[The Whisper sale](https://chenyiheng162-byte.github.io/sotto/#/sale/0xa5A665a52AE7e7423Be2B994F6BdfeccD7A19179) takes bids until 31 January 2027, 23:59 UTC.

**No wallet?** [Walk through a real sale](https://chenyiheng162-byte.github.io/sotto/#/replay): a replay of one settled
on testnet, from sealed bids to claims, with every transaction linked. Or open a sale to read what the chain stores for
each bid. On an open sale you can run the real encryption in your browser without sending anything to the chain. On a
settled sale, press "Run the checks" and read "What this sale revealed".

To bid you need tBNB. The [BNB Chain faucet](https://www.bnbchain.org/en/testnet-faucet) asks for 0.002 BNB on mainnet;
the [docs list other faucets](https://docs.bnbchain.org/bnb-smart-chain/developers/faucet/).

> Unaudited hackathon software. BSC testnet and test tokens only.

## For judges

One page with a one-minute check: [docs/JUDGES.md](docs/JUDGES.md).

**No wallet needed:**

1. [Walk through a real sale](https://chenyiheng162-byte.github.io/sotto/#/replay): a replay of a sale settled on BSC
   testnet (sealed bids as ciphertext handles, close, certificate, claims), each step linked to BscScan. The page reads
   recorded data and sends no transaction. **Run the checks** in step 3 compares its certificate with the live chain,
   with no wallet. After `npm ci`, `node scripts/replay-data.mjs` checks that data against the chain, and `npm test`
   checks it against [the evidence file](docs/evidence/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E.json).
2. [The same sale, live](https://chenyiheng162-byte.github.io/sotto/#/sale/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E): press
   **Run the checks**, then read **What this sale revealed**.
3. [One bid from that sale](https://testnet.bscscan.com/tx/0x5532d42b14afc9c847ae6657843e185207d08f1ae11e4dc18acf3c1b9d4c0c2c):
   the transaction carries ciphertext handles, not a price or a budget.
4. [Open sale](https://chenyiheng162-byte.github.io/sotto/#/sale/0xa5A665a52AE7e7423Be2B994F6BdfeccD7A19179): press
   **Encrypt only** to encrypt a bid in your browser (the first time downloads several megabytes, so it can take a
   while on a slow connection). Nothing goes to the chain; Zama's testnet relayer receives the ciphertext to check it.

The problem: in a public token launch, bots read what others will pay, and commit-reveal auctions publish every bid
in the end. Sotto is for issuers who want one fair price, and for buyers who do not want to show their hand.

| Track | What to look at | State today |
| --- | --- | --- |
| Zama: confidential onchain finance | [The live app](https://chenyiheng162-byte.github.io/sotto/), [who can see what](#who-can-see-what), [one full sale on testnet](#deployment) | Deployed on BSC testnet with real FHE |
| Four.meme: private moves, public memes | [The OpenFour curve module](#fourmeme-and-openfour), [its testnet run](docs/evidence/openfour-testnet.json), [its fork run](docs/evidence/openfour-fork.json), [threat model](docs/PRIVACY.md), [misuse risks and next steps](docs/LIMITATIONS.md) | Ran end to end on BSC testnet on our own copy of OpenFour, with our own test bidders and buyer. Not registered with OpenFour |
| Flap: privacy-powered token launches | [The Launcher](#flap-pool-launch), [design and limits](docs/FLAP.md), [fork run output](docs/evidence/flap-fork.txt), [dry run on live testnet state](docs/evidence/flap-simulation.txt), [recording](https://chenyiheng162-byte.github.io/sotto/flap-demo.mp4), [testnet round, every transaction](docs/evidence/flap-testnet.json), [testnet launch, every transaction](docs/evidence/flap-launch-testnet.json) | Ran end to end on BSC testnet with our own test bidders: Flap's real Portal created the Launcher, three bids under real Zama encryption settled, and [the launch](https://testnet.bscscan.com/tx/0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9) opened a PancakeSwap pool at the certified price. That round was priced in Flap's test dollar. A [BNB round](https://testnet.bscscan.com/address/0x91077cb600F63bB3f761E04eC461A03B0b69c6a3) ran on testnet up to the claims; BNB launches ran on forks only |

Simulated or mocked: the payment token on testnet is a test token; local tests, the Flap recording and the first pass of
the Flap fork run use Zama's mock encryption, and that recording uses a stand-in Portal. Where each idea comes
from and what is new: [prior work](#prior-work-and-what-is-new). A short write-up: [docs/ARTICLE.md](docs/ARTICLE.md).

## How a sale works

1. **Open.** The issuer publishes the supply, a ladder of up to 16 prices, a deadline and an optional minimum raise.
   `SottoFactory.launch` creates a plain fixed-supply ERC-20 and moves the tokens on sale into a fresh contract.
2. **Bid.** `bid(encryptedRung, encryptedBudget, proof)` pulls the budget in confidential USDC (ERC-7984). The contract
   adds the budget to the encrypted demand of every rung at or below the bidder's limit.
3. **Close.** After the deadline anyone calls `close()`. The contract finds the highest rung `k` where demand covers the
   supply, using encrypted comparisons, and marks three values for public decryption.
4. **Certify.** Anyone submits the three values with the key-management network's signatures to `finalize()`. The
   contract checks the signatures and the pricing rule in the clear.
5. **Claim.** Every bidder gets two encrypted transfers: tokens and a refund. Winners and losers follow the same path,
   so a claim does not show who won. Winners can unwrap to the plain ERC-20, which is public and can show it.

### The clearing certificate

| Public number | What it shows |
| --- | --- |
| Clearing rung `k` | The price everyone pays, `p[k]` |
| `D[k]`, total budget at rung `k` or higher | `D[k] ≥ lots × p[k]`: the whole supply sells at this price |
| `D[k+1]`, total budget above rung `k` | `D[k+1] < lots × p[k+1]`: it would not sell at any higher price |

The same numbers fix the allocation. Bids above `k` are filled first, bids at `k` share the rest pro rata, and bids
below `k` are refunded. If demand never covers the supply, everyone is filled at the lowest price and unsold tokens go
back to the issuer. If the raise is below the issuer's minimum, nothing is sold and every bid is refunded. "Run the checks" on a sale page repeats the verification in the browser with a fresh decryption.

**What this checks, and what it does not.** Anyone can confirm that the contract applied its pricing and allocation rule
to the three numbers. They are not an independent proof that the two totals are the true sums of the bids: the price and
the totals come from the same encrypted computation and the same KMS signatures.

**Why publish the totals and not only the price.** They turn the divisors of the pro-rata rule into plaintext. So bids at
the clearing rung share what is left in proportion to budget, each claim is computed on its own, and closing never loops
over bids. The cost is that two sums become public, which matters when there are few bids.

## Who can see what

| Information | Visible to |
| --- | --- |
| A bid's limit price, budget, fill and refund | The bidder, and any viewer the bidder grants |
| The rest of the demand curve | Nobody, including the issuer |
| The three certificate numbers | Everyone, after the sale closes, even if it fails. With one bid, they reveal its budget and often its limit price |
| Bidder addresses, bid times, number of bids | Everyone |
| Amounts moved between USDC and cUSDC | Everyone |

**Showing a bid to an auditor.** Under "Your bids", a bidder names an address. That wallet opens the same sale page and
finds "Bids shared with you", where it decrypts those bids and no others. The grant is per bid and permanent. A bid shared
before it was claimed has to be shared again to include what was spent and received. The auditor needs no gas: reading asks
for a signature.

Read [docs/PRIVACY.md](docs/PRIVACY.md) for the threat model, and [docs/LIMITATIONS.md](docs/LIMITATIONS.md) for what
Sotto does not protect against.

## Run it

You need Node.js 22.23 or later. Nothing else: the local chain includes a mock FHEVM.

```bash
npm install && npm --prefix web install
npm run compile && npm test        # 47 contract tests, 3 for the leak panel, 7 for the replay page and its checks, 3 for who can read a bid, 19 for a first-time visitor's wallet, 14 for the web page's rules
npm run leakage                    # the seeded leakage table in docs/PRIVACY.md
```

GitHub Actions runs the install, compile, tests, typecheck, web build and local-chain flow below on every push to `main`.
A second workflow, [Forks](.github/workflows/forks.yml), runs `openfour:fork`,
`fork:flap` and `flap:simulate` against BSC testnet state.

Full demo on a local chain, in three terminals:

```bash
npm run chain                      # 1: local chain
npm run abi && npm run deploy:local && npm run demo:local   # 2: deploy and play one whole sale
npm run web:local                  # 3: http://127.0.0.1:5199
```

On BSC testnet:

```bash
npm run wallets                    # creates throwaway keys in .secrets/ (git-ignored), prints addresses
npm run simulate:testnet           # no tBNB needed: dry-runs everything against live protocol contracts
npm run deploy:testnet             # needs about 0.001 tBNB on the deployer address
npm run demo:testnet               # one real sale with four bidders, about 0.004 tBNB, saved to docs/evidence/
npm run web                        # web app on BSC testnet
```

The app works with any browser wallet. It can also create a throwaway test wallet in the browser, which needs a little
tBNB for gas.

`node scripts/record-demo.mjs demo.mp4` records the [demo video](https://chenyiheng162-byte.github.io/sotto/demo.mp4) from the
published app: a replay of our own settled testnet sale, then its live page with **Run the checks**. It uses no wallet and
sends no transaction. The top of the script lists what it needs.

## Deployment

<!-- DEPLOYMENT:START -->
BSC testnet, chain ID 97. Sources are verified on Sourcify.

| Contract | Address | Source |
| --- | --- | --- |
| `SottoFactory` | [`0x0de9b827135d79c31761b26ada9a1c59757c8716`](https://testnet.bscscan.com/address/0x0de9b827135d79c31761b26ada9a1c59757c8716) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x0de9b827135d79c31761b26ada9a1c59757c8716) |
| `SottoSale implementation` | [`0x6ee41f42b2ED7CFbe365f9aAF1C062DBF3AF93DC`](https://testnet.bscscan.com/address/0x6ee41f42b2ED7CFbe365f9aAF1C062DBF3AF93DC) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x6ee41f42b2ED7CFbe365f9aAF1C062DBF3AF93DC) |
| `ConfidentialWrapperFactory` | [`0x35e14e8138218688149df2b4759216c764c5c427`](https://testnet.bscscan.com/address/0x35e14e8138218688149df2b4759216c764c5c427) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x35e14e8138218688149df2b4759216c764c5c427) |
| `SottoCurveModule (OpenFour)` | [`0xeefed74028df8443ad3b3c0776726426412141bf`](https://testnet.bscscan.com/address/0xeefed74028df8443ad3b3c0776726426412141bf) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0xeefed74028df8443ad3b3c0776726426412141bf) |

### One full sale on testnet

[Sale `0xd2082AEA…`](https://testnet.bscscan.com/address/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E), four bidders, 200M tokens in 200 lots. Every bid below was encrypted and decrypted by the
live Zama testnet, not a mock. The full list of transactions is in
[`docs/evidence/`](docs/evidence/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E.json).

| Step | Transaction |
| --- | --- |
| Open sale | [view](https://testnet.bscscan.com/tx/0x2c1907aa06c12d62c9eb3744ddc734276a5a8329d8d7b4471484bbcf407dc879) |
| Ada: sealed bid | [view](https://testnet.bscscan.com/tx/0x5532d42b14afc9c847ae6657843e185207d08f1ae11e4dc18acf3c1b9d4c0c2c) |
| Ben: sealed bid | [view](https://testnet.bscscan.com/tx/0x6ac2da1572c080791704d0273ce82ae9d9044eb8faf490a05f149dd0344ccdb3) |
| Cleo: sealed bid | [view](https://testnet.bscscan.com/tx/0x98d58559fd4e9091b65094d9bd7548fadb2d98e8a9c8ecc7c0e2eec5f095ef9f) |
| Dov: sealed bid | [view](https://testnet.bscscan.com/tx/0x6216cfda9558e4a42741f52c06c01773a2f2a748c40dbcccbbcd2410dd335b6c) |
| Close | [view](https://testnet.bscscan.com/tx/0xab7e997dc3f6c199bcb76f88a94381fcffbace9b7fd2e900eb5698eebf4a7a86) |
| Finalize | [view](https://testnet.bscscan.com/tx/0x071d4faeaa2a24ecdd5cf3d8ace20f719607d467e5c606751f4af0c42df0ce43) |
| Ada: claim | [view](https://testnet.bscscan.com/tx/0xb1e42370f04f78e8563e9e8b2634fd4fb77f9416d4d96b2767a5df2f97d62ee6) |
| Dov: claim | [view](https://testnet.bscscan.com/tx/0xaec55993f38b3cbe310e0ef474528fb8f499ec52762bc0f87b9903f95252221b) |

The certificate: price 2.00, demand at it 450, demand above it 250. Selling everything at 2.00 takes 400, and at 2.50 it
takes 500, so 2.00 is the highest price that works. We decrypted the demo bidders' own results to check them:

| Bidder | Limit | Budget | Spent | Tokens |
| --- | --- | --- | --- | --- |
| Ada | 4.00 | 150 | 150 | 75M |
| Ben | 2.50 | 100 | 100 | 50M |
| Cleo | 2.00 | 200 | 150 | 75M |
| Dov | 1.00 | 175.50 | 0 | 0 |

Ben, who won, and Dov, who lost, each have a claim that used 1,067,896 gas.
<!-- DEPLOYMENT:END -->

### Contracts of the Flap and OpenFour testnet runs

Deployed for the [Flap launch](docs/evidence/flap-launch-testnet.json) and the
[OpenFour run](docs/evidence/openfour-testnet.json). Sources are verified on Sourcify.

| Contract | Address | Source |
| --- | --- | --- |
| `SottoFactory` (Flap test dollar) | [`0x3d6a32533c238105a093854b0edc78e00c75fad0`](https://testnet.bscscan.com/address/0x3d6a32533c238105a093854b0edc78e00c75fad0) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x3d6a32533c238105a093854b0edc78e00c75fad0) |
| `SottoSale` implementation (Flap test dollar) | [`0xd6e65071e9187e6fb55405cfb97a1e5c2d9b85bb`](https://testnet.bscscan.com/address/0xd6e65071e9187e6fb55405cfb97a1e5c2d9b85bb) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0xd6e65071e9187e6fb55405cfb97a1e5c2d9b85bb) |
| `SottoQuoteLauncherFactory` | [`0x6323039ef7ef43f664b674a8910be8eb6efa7b0a`](https://testnet.bscscan.com/address/0x6323039ef7ef43f664b674a8910be8eb6efa7b0a) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x6323039ef7ef43f664b674a8910be8eb6efa7b0a) |
| `SottoLauncher` implementation | [`0x6763648a87e658561bdfe22d4b14590e65486f5e`](https://testnet.bscscan.com/address/0x6763648a87e658561bdfe22d4b14590e65486f5e) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x6763648a87e658561bdfe22d4b14590e65486f5e) |
| `ConfidentialWrapper` (Flap test dollar) | [`0x60524ea12a2775fb9137738af34e1a9ee6ded4f2`](https://testnet.bscscan.com/address/0x60524ea12a2775fb9137738af34e1a9ee6ded4f2) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x60524ea12a2775fb9137738af34e1a9ee6ded4f2) |
| `SottoPresetValidator` (OpenFour) | [`0x69133003ac45d4cce71865cacd6e6f1c2920d67e`](https://testnet.bscscan.com/address/0x69133003ac45d4cce71865cacd6e6f1c2920d67e) | [Sourcify](https://sourcify.dev/server/repo-ui/97/0x69133003ac45d4cce71865cacd6e6f1c2920d67e) |

Payment token: Zama's [cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78).

## Cost

Gas is from the testnet sale above, with 8 rungs. HCU is from the test suite, with 16 rungs, the maximum. Protocol limits are 20M HCU per transaction and 5M HCU of depth.

| Step | Gas, 8 rungs on testnet | HCU, 16 rungs | HCU depth, 16 rungs |
| --- | --- | --- | --- |
| Open a sale | 2.95M | – | – |
| Bid | 1.48M to 1.71M | 4.87M | 0.42M |
| Close | 1.03M | 4.39M | 1.00M |
| Finalize | 1.17M | 0.80M | 0.37M |
| Claim | 1.07M | 3.36M | 2.40M |

A bid costs the same no matter how many bids there are, and closing does not loop over bids.

## Four.meme and OpenFour

[`SottoCurveModule`](contracts/openfour/SottoCurveModule.sol) fills the Curve slot of an OpenFour preset. While the
sealed round runs, the module refuses every trade, so there is nothing to snipe. After settlement the public OpenFour
round opens at the certified price.

`npm run openfour:fork` runs this against OpenFour Core on a local fork of BSC testnet: buys are refused until the sale
settles, then fill at the certified price, and the token sells out and migrates to PancakeSwap. The same steps ran on
BSC testnet on our own copy of OpenFour ([every transaction](docs/evidence/openfour-testnet.json),
[the buy that sold out and migrated](https://testnet.bscscan.com/tx/0x7dcbaf04944063030a63781df385fa42fd8e2d8b916d77898783875e79bdfa16)), with our own test bidders and buyer. It is not
registered with OpenFour, and the public round sells a different token from the sealed one. See
[docs/OPENFOUR.md](docs/OPENFOUR.md).

## Flap Pool Launch

[`SottoLauncher`](contracts/flap/SottoLauncher.sol) is a Flap Pool Launch Launcher whose raise is a sealed round: bids in
confidential WBNB, one price for every winner, and the whole raise opens the PancakeSwap pool at that price. If the
launch cannot happen, voucher holders get the raise back. `npm run fork:flap` checks it against Flap's real Portal on
local forks of BSC testnet, in two passes: the sealed round (mock FHE), then the launch with that result carried over.
On BSC testnet, Flap's Portal created [a Launcher](https://testnet.bscscan.com/address/0x91077cb600F63bB3f761E04eC461A03B0b69c6a3) and one round ran up to the launch with real Zama encryption: three
sealed bids, settlement, the raise received as WBNB, three claims ([every transaction](docs/evidence/flap-testnet.json)).
The launch itself was not sent in that BNB round: a test raise is far below the roughly 1,500 USD Flap asks for. See
[docs/FLAP.md](docs/FLAP.md).
`npm run flap:simulate` needs no key and sends nothing: on live BSC testnet state, Flap's Portal creates the Launcher and
three bids encrypted by the live Zama testnet are accepted ([output](docs/evidence/flap-simulation.txt)).
`npm run flap:testnet` is the script behind the recorded testnet round.
A Launcher can also raise in an ERC-20 quote token. `npm run flap:launch` runs that to the launch and redemption. It has
run on the public testnet with our own test bidders: the pool opened at the certified price
([launch transaction](https://testnet.bscscan.com/tx/0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9), [every transaction](docs/evidence/flap-launch-testnet.json)).

The web app has a **Flap launch** page that drives the whole flow on a local chain, against a stand-in Portal with mock
encryption. [On the published site](https://chenyiheng162-byte.github.io/sotto/#/flap) anyone can create a Launcher through
Flap's real Portal on BSC testnet and bid on it with real encryption. Captioned, silent recording of the local flow
(57 seconds, played at 1.3x):
[flap-demo.mp4](https://chenyiheng162-byte.github.io/sotto/flap-demo.mp4).

```bash
npm run chain        # terminal 1
npm run flap:local   # terminal 2, once
npm run web:local    # then open http://127.0.0.1:5199/#/flap
```

`npm run check:web` drives headless Chrome with a simulated wallet (local chain, mock encryption): settle, launch, claim,
redeem, the refund of a failed round, an unwrap that one browser starts and another finishes, and a bid that its bidder
shares with an auditor in a second browser.
`node scripts/check-web-fork.mjs` clicks **Settle** and **Claim** in the production build on a fork of BSC testnet, with
the live Zama relayer doing the public decryption. It needs the network and an RPC that still serves the old block.

### Reused from Sotto, and added for Flap

| | Contents |
| --- | --- |
| Reused, unchanged | `SottoSale`, `SottoFactory`, `ConfidentialWrapper`, `LaunchToken`: the encrypted demand curve, the clearing certificate, claims and refunds |
| Added | `contracts/flap/SottoLauncher.sol`, `SottoLauncherFactory.sol` and `SottoQuoteLauncherFactory.sol`, `contracts/mocks/` stand-ins for the Portal and WBNB, `test/SottoLauncher.ts` (16 tests), `scripts/flap-fork.ts`, `scripts/flap-simulate.mjs`, `scripts/flap-testnet.mjs`, `scripts/flap-launch.mjs`, `docs/FLAP.md` |
| Flap's own code | `contracts/flap/vendor/`, see [NOTICE.md](NOTICE.md) |

The [deployment above](#deployment) lists Sotto's sealed sale and OpenFour module; the Flap addresses are in
[flap-testnet.json](docs/evidence/flap-testnet.json). Also added for Flap: `web/src/components/Flap.tsx`, `web/src/lib/flap.ts`, `scripts/flap-local.mjs` and
`scripts/record-flap.mjs`.

## Repository

| Path | Contents |
| --- | --- |
| `contracts/` | Sale, factory, confidential wrapper, launch token, OpenFour curve module and preset validator, Flap Launcher |
| `test/` | 47 contract tests, including 25 random sales checked against an independent model in `model.ts` and 16 for the Flap Launcher; 3 for the leak panel; 7 for the replay page and its checks; 3 for who can read a bid; 19 for a first-time visitor's wallet; 14 for the web page's rules |
| `scripts/` | Deploy, end-to-end scenario, testnet simulation, OpenFour and Flap fork runs, leakage table, local Flap setup, video recorders, page check |
| `web/` | React app using `@zama-fhe/sdk` |
| `docs/` | Architecture, privacy model, limitations, OpenFour and Flap integrations |

## Mainnet path

The contracts pick the Zama configuration from the chain ID and already cover BNB Chain mainnet (56). Before real money:
an external audit, a relayer API key behind a proxy, a mainnet confidential stablecoin as the pay token, and a decision
on the limits described in [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Prior work and what is new

Uniform-price auctions and sealed bids are old ideas, and encrypted auctions exist as FHEVM examples. Sotto builds on
Zama's FHEVM library, OpenZeppelin's ERC-7984 contracts and Zama's Hardhat template. Zama ran a
[sealed-bid auction on its own protocol](https://docs.zama.org/auction/how-it-works) with a different trade-off:

| | Commit–reveal | Zama Public Auction | Sotto |
| --- | --- | --- | --- |
| A bid's price | Public after the reveal | Public | Encrypted |
| A bid's size | Public after the reveal | Encrypted | Encrypted (a budget) |
| Losing bids | Published at the reveal | Price is public; size after settlement not documented there | Stay encrypted |
| Bids at the clearing price | Depends on the contract | Pro rata | Pro rata by budget |
| Extra public totals | All bids | Not documented there | Demand at the clearing price and one step above |

Sotto's price is one rung of a public ladder of at most 16, which is what lets the price stay encrypted. What is new here
is the design:

- an encrypted demand curve over a public ladder, so bidding and closing cost does not grow with the number of bids;
- a three-number clearing certificate, which lets anyone check the pricing rule without opening the bids or the curve;
- claims that look the same for winners and losers.

The code, the documentation and the demo recordings were made with AI assistance.

## License

MIT. See [NOTICE.md](NOTICE.md) for third-party code and Zama's separate patent terms.
