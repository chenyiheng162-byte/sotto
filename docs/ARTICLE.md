# Sotto: a token sale where your bid stays encrypted

When a token launches in public, everyone can read what you are willing to pay, and bots act on it. Commit-reveal
auctions only delay this: at the reveal every bid is published, the losing ones too.

Sotto keeps the bids encrypted for good. A bidder picks a limit price from a public ladder and a budget. Both are
encrypted in the browser with the Zama Protocol before they reach BNB Chain. The contract adds each budget into the
demand at every price the bidder accepts, without decrypting anything.

When bidding closes, the contract finds the highest price at which demand covers the supply, still under encryption.
Then three numbers are opened: that price, the demand at it and the demand one step higher. Anyone can check that the
pricing rule was applied to them. Every winner pays the same price, and winners and losers claim in the same way.

## What stays private, and what does not

Limit prices, budgets, fills and refunds are readable by the bidder and by anyone the bidder grants. Bidder addresses,
bid times, the number of bids, the three numbers and the amounts wrapped into the confidential token are public. With few
bidders the three numbers can reveal one bidder's budget, and with one bid they always do. The full threat model is in
[PRIVACY.md](PRIVACY.md).

## Where it goes next

The sealed sale is on BSC testnet with real encryption. Two extensions reuse it. A curve module for OpenFour keeps a
public round shut until the sealed price is certified, then opens at that price. A Flap Pool Launch Launcher puts the
whole raise into the token's first pool at that price. On BSC testnet the Launcher has run a BNB round up to the launch and
a round priced in Flap's test dollar through the launch; BNB launches have run only on local forks. The OpenFour module has
run on BSC testnet on our own copy of OpenFour, which is not registered with them. Sotto is unaudited and uses test tokens
only.

- App: https://chenyiheng162-byte.github.io/sotto/
- Code: https://github.com/chenyiheng162-byte/sotto

Written with AI assistance.
