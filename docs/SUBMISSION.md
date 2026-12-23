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
- App: https://chenyiheng162-byte.github.io/sotto/ (the sealed sale; the Flap page there only reads Flap's Portal, once
  this branch is deployed)
- Video (Flap, silent with captions): https://chenyiheng162-byte.github.io/sotto/flap-demo.mp4
- Video (the sealed sale): https://chenyiheng162-byte.github.io/sotto/demo.mp4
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
confidential WBNB, the raise, and a winner's fill once they redeem it. Because wrapping is public, a bid's size stays
hidden only if the bidder wraps a different, larger sum or wraps ahead of time; the demo page wraps a round 5 BNB as a
separate step.

## What works now

- `npm run fork:flap` checks the Launcher against Flap's real Pool Launch Portal on local forks of BSC testnet. It runs
  in two passes: the sealed round with Hardhat's mock FHE (the factory marked enabled in the forked state), then the
  launch on a chain 97 fork with that result written into the sale. The PancakeSwap pool opened at the certified price.
- A Flap launch page in the web app: create, bid, settle, launch, claim and redeem on a local chain, with a stand-in
  Portal and mock encryption. On BSC testnet it only reads Flap's Portal.
- 10 Launcher tests cover the pool price, refunds, access control and the order of steps (40 tests in total)

## Limits

Unaudited. Not deployed to a public network, so real Zama encryption and Flap's launch have never run together. The web
pages run the Flap flow only on a local chain: the Portal there is a stand-in and the encryption is a mock. They have no
refund screen for a cancelled launch and no button to unwrap leftover confidential WBNB. The fork check is two passes, not one continuous run. Mainnet use needs Flap to audit and enable the
factory. See docs/FLAP.md and docs/LIMITATIONS.md.

## Built with

Solidity, Zama FHEVM, ERC-7984, OpenZeppelin Confidential Contracts, Flap Pool Launch, PancakeSwap, Hardhat, viem

## Prior work and what is new in this update

Sotto's sealed sale, web app, OpenFour module and testnet deployment existed before the Flap work and were already
entered in this hackathon. New: `contracts/flap/` (SottoLauncher, SottoLauncherFactory), its tests and mocks,
`scripts/flap-fork.ts`, the Flap launch page, `scripts/flap-local.mjs`, the demo recorder and `docs/FLAP.md`. The files
in `contracts/flap/vendor/` are Flap's, as listed in NOTICE.md. The new code, the demo recording and this text were made
with AI assistance.

## Demo video

`docs/flap-demo.mp4`, silent with English captions, recorded by `scripts/record-flap.mjs` from headless Chrome. It shows
the Flap page on a local chain (stand-in Portal, mock encryption, clock moved past the deadline; the captions say so), then
a live read-only call to Flap's Portal on BSC testnet, then the text output of
an `npm run fork:flap` run made separately (labelled as recorded output on screen). About 88 seconds.

## Remaining steps

| Step | Who |
| --- | --- |
| Merge `feat/flap-pool-launch`, push, and publish the web build and `flap-demo.mp4` to `gh-pages` | Project owner |
| Watch the video | Project owner |
| Edit the HackQuest entry: add the track, the paragraph and the new links | Project owner |
| Post on X about the Flap update | Project owner |
| Optional: deploy to BSC testnet (steps in docs/FLAP.md; needs a wallet signature and tBNB; deploy script not written) | Project owner |

Deadline: 2027-01-15 23:59 UTC.
