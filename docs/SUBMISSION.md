# Submission text for the Flap track

Draft, not submitted. Use it only after the Flap branch is merged and pushed, so that the code link shows what the text
describes. Where: HackQuest, My Hackathon, Edit Submission. Keep the existing Zama and Four.meme tracks and add the Flap
one.

## Name

Sotto

## Tagline

Sealed-bid token launches. One price for every winner, and losing bids are never revealed.

## Track to add

Flap — Privacy-Powered Token Launches

## Tags

Privacy, FHE, DeFi, Launchpad, BNB Chain, Zama, Flap

## Links

- Code: https://github.com/chenyiheng162-byte/sotto
- App (the sealed sale; no Flap pages yet): https://chenyiheng162-byte.github.io/sotto/
- Video (the sealed sale; a Flap video still has to be recorded): https://chenyiheng162-byte.github.io/sotto/demo.mp4
- X post: keep the link already in the entry

## Paragraph to append to the description

**Flap Pool Launch: a sealed-bid raise that opens the pool**
SottoLauncher is a Flap Pool Launch Launcher. A creator opens it through Flap's Portal. Bidders offer confidential WBNB
with an encrypted limit price and budget, and every winner pays one certified price. The whole raise then seeds the
token's PancakeSwap pool at that price, and winners redeem a voucher 1:1 for the Flap token. If the launch cannot happen,
voucher holders get the raise back.

## What it protects, and what stays public

Protected: each bid's limit price and size, and the demand curve apart from the certificate numbers, so there is no
visible order book to copy or front-run during the raise. Public: bidder addresses, bid times, the amounts wrapped into
confidential WBNB, the raise, and a winner's fill once they redeem it.

## What works now

- `npm run fork:flap` checks the Launcher against Flap's real Pool Launch Portal on local forks of BSC testnet. It runs
  in two passes: the sealed round with Hardhat's mock FHE (the factory marked enabled in the forked state), then the
  launch on a chain 97 fork with that result written into the sale. The PancakeSwap pool opened at the certified price.
- 10 Launcher tests cover the pool price, refunds, access control and the order of steps (40 tests in total)

## Limits

Unaudited. Not deployed to a public network, so real Zama encryption and Flap's launch have not run together. Not in the web app. Mainnet use needs Flap to audit and enable the factory.
See docs/FLAP.md and docs/LIMITATIONS.md.

## Built with

Solidity, Zama FHEVM, ERC-7984, OpenZeppelin Confidential Contracts, Flap Pool Launch, PancakeSwap, Hardhat, viem

## Prior work and what is new in this update

Sotto's sealed sale, web app, OpenFour module and testnet deployment existed before the Flap work and were already
entered in this hackathon. New: `contracts/flap/` (SottoLauncher, SottoLauncherFactory), its tests and mocks,
`scripts/flap-fork.ts` and `docs/FLAP.md`. The files in `contracts/flap/vendor/` are Flap's, as listed in NOTICE.md.
The new code was written with AI assistance.

## Demo script (under 2 minutes)

Screen recording of a terminal and the existing web app. Say on screen that the Flap part has no web pages yet.

| Time | Screen | Narration |
| --- | --- | --- |
| 0:00–0:15 | README, Flap Pool Launch section | Public launches leak what buyers will pay. SottoLauncher is a Flap Pool Launch whose raise is a sealed round. |
| 0:15–0:40 | Web app, placing a bid on a Sotto sale | A bid is a limit price and a budget, both encrypted in the browser. This is the existing Sotto sale that the Launcher reuses. |
| 0:40–0:55 | docs/FLAP.md, sequence diagram | The Portal creates the Launcher. It sells vouchers, settles the sale, and opens the pool with the whole raise. |
| 0:55–1:35 | Terminal, `npm run fork:flap` (cut the waiting) | On forks of BSC testnet, against Flap's real Portal. Pass one: three sealed bids and one certified price, with a mock of the encryption. Pass two: that result is carried to a second fork, where the PancakeSwap pool opens at the certified price and vouchers redeem one for one. |
| 1:35–1:55 | docs/FLAP.md, "Status and limits" | Unaudited and not yet on a public network. Mainnet needs Flap to audit and enable the factory. |

## Remaining steps

| Step | Who |
| --- | --- |
| Merge `feat/flap-pool-launch` and push | Project owner |
| Record the video above and upload it | Project owner |
| Edit the HackQuest entry: add the track, the paragraph and the new links | Project owner |
| Post on X about the Flap update | Project owner |
| Optional: deploy to BSC testnet (steps in docs/FLAP.md; needs a wallet signature and tBNB; deploy script not written) | Project owner |
| Optional: web pages for bidding on a Launcher's sale | Not started |

Deadline: 2027-01-15 23:59 UTC.
