# Sotto: judge brief

**Sotto sells new tokens by sealed bid on BSC testnet. Bids stay encrypted, every winner pays one price, and anyone can
check that the pricing rule was followed.**

[Live app](https://chenyiheng162-byte.github.io/sotto/) · [demo video, under 3 minutes, silent with captions](https://chenyiheng162-byte.github.io/sotto/demo.mp4) · [What to look at, by track](../README.md#for-judges)

**The problem.** Public bids show bots what others will pay, so launches get sniped. Commit-reveal only delays this: the
reveal publishes every bid. In Sotto, each bid's limit price and budget are encrypted in the browser. The contract finds
the clearing price under encryption, then opens three numbers: the price, the demand at it, and the demand one step above.

## Verify it in one minute, no wallet

1. Open [this settled sale](https://chenyiheng162-byte.github.io/sotto/#/sale/0xd2082AEA5395af32f1b79FEBA0888BbA43f8FF9E),
   our own test with scripted bidders.
2. Press **Run the checks**. Five lines should read "Pass". At 2.00, demand of 450 covers the 400 needed. At 2.50, 250
   does not cover 500. So 2.00 is the highest price that sells everything.
3. Under **What the chain sees**, each bid's price and budget are only encrypted handles.

With more time, [walk through the sale](https://chenyiheng162-byte.github.io/sotto/#/replay), or press **Encrypt only** on
the [open sale](https://chenyiheng162-byte.github.io/sotto/#/sale/0xa5A665a52AE7e7423Be2B994F6BdfeccD7A19179) (until 31
January 2027). It encrypts a sample bid in your browser and sends no transaction: usually under a minute, up to a few
minutes on a slow connection.

## Sponsor features used

- **Zama:** demand and price are computed on encrypted values, and the contract checks the key-management network's
  signatures on the three opened numbers. Payments use confidential USDC (ERC-7984), and the web app uses
  `@zama-fhe/sdk`. The sale above ran on the live Zama testnet, not a mock.
- **Flap:** on BSC testnet, Flap's Portal created a Sotto Launcher, three encrypted bids settled, and
  [the launch](https://testnet.bscscan.com/tx/0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9)
  opened a PancakeSwap pool at the certified price ([evidence](evidence/flap-launch-testnet.json)). That round was priced
  in Flap's test dollar, with our own bidders. A BNB round ran up to the claims; BNB launches ran only on local forks.
- **Four.meme:** an OpenFour curve module refuses trades until the sealed sale settles. It ran on
  BSC testnet, with our own bidders and buyer, on our own copy of OpenFour ([evidence](evidence/openfour-testnet.json)).
  You can [check that sale](https://chenyiheng162-byte.github.io/sotto/#/sale/0xaF49ab145E534001bDb3Fa27fBF44C623E3D5421)
  in the app. The copy is not registered with OpenFour.

## Not done yet

- Unaudited, on BSC testnet, with test tokens only. See the [mainnet path](../README.md#mainnet-path).
- Small sales are not private. In the sale above, the public totals differ by 200 USDC, which is one bidder's whole
  budget. There is no minimum number of bids.
- Bidder addresses, bid times and the number of bids are public. Wrapping and unwrapping tokens can give hints.
- The checks confirm the pricing rule. That the totals are the true sums of the bids rests on the Zama Protocol.
- An issuer can bid from other wallets to push the price up.

Written with AI assistance. Details: [privacy model](PRIVACY.md), [limitations](LIMITATIONS.md).
