# Text for adding the Flap track to the HackQuest entry (not submitted yet)

Use only after the branch is merged and pushed, so that the code link shows what the text describes.
Where: HackQuest, My Hackathon, Edit Submission. Keep the existing Zama and Four.meme tracks and add
"Flap — Privacy-Powered Token Launches". The four required links stay the same.

## Paragraph to append to the description

**Flap Pool Launch: a sealed-bid raise that opens the pool**
SottoLauncher is a Flap Pool Launch Launcher. A creator opens it through Flap's Portal. Bidders offer confidential WBNB
with an encrypted limit price and budget, and every winner pays one certified price. The whole raise then seeds the
token's PancakeSwap pool at that price, and winners redeem a voucher 1:1 for the Flap token. If the launch cannot happen,
voucher holders get the raise back.

What it protects: bid price and size, and the demand curve apart from the certificate numbers, so there is no visible
order book to copy or front-run during the raise. What stays public: bidder addresses, the amounts wrapped into
confidential WBNB, the raise, and a winner's fill once they redeem it.

How to check it: `npm run fork:flap` runs the whole flow against Flap's real Pool Launch Portal on a local fork of BSC
testnet, with Hardhat's mock FHE. 10 more tests cover refunds and the order of steps.

Status: working prototype, unaudited, not yet deployed to a public network, and not yet in the web app. Mainnet use needs
Flap to audit and enable the factory.

## New in this update

`contracts/flap/` (SottoLauncher, SottoLauncherFactory), its tests and mocks, `scripts/flap-fork.ts` and `docs/FLAP.md`.
The files in `contracts/flap/vendor/` are Flap's, as listed in NOTICE.md.
