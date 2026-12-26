# Limitations, misuse risks and next steps

## Known limitations

- **Unaudited.** Do not use it with real funds.
- **Shill bidding.** An issuer can bid from other wallets to push the price up. The money comes back to them as the
  raise, so the main cost is the tokens they buy instead of selling. Sealed bids make it harder, because the issuer
  cannot see where to place the shill, but no auction without identity checks can fully prevent it.
- **Few bidders.** The certificate says more about each person when fewer people bid, and with a single bid it reveals
  that bid's budget and often its limit price. There is no minimum number of bids in the deployed contract. See
  [PRIVACY.md](PRIVACY.md#how-much-three-numbers-give-away).
- **No cancellation.** A bid cannot be withdrawn or changed. A bidder can add another bid.
- **Discrete prices.** The clearing price is a rung, so it can be up to one step below the ideal price.
- **Existing tokens.** `sellExisting` accepts any ERC-20. A token whose owner can freeze it can stop settlement, which
  ends in full refunds after 7 days. Fee-on-transfer and rebasing tokens are not supported.
- **Waiting.** The first encryption in a browser downloads about 8 MB of encryption code and key: usually under a minute,
  up to a few minutes on a slow connection.

## Misuse risks

- **Worthless tokens.** A fair price mechanism says nothing about whether a token is worth buying.
- **False confidence.** "Verified price" means that the pricing rule was followed. It is not a judgement of the issuer.
- **Hiding from rules.** Amounts are private, but addresses are not. Bidders can give an auditor permanent access to
  their bids with `grantView`. An issuer who must screen buyers needs an allowlist, which Sotto does not have.

## What is simulated

- The payment token is a test token that anyone can mint.
- Local tests use Zama's cleartext mock: it checks logic and access rules, not cryptography. Testnet uses real FHE.
- The OpenFour module has run against OpenFour Core on a local fork and, on our own copy of OpenFour, on BSC testnet
  ([OPENFOUR-TESTNET.md](OPENFOUR-TESTNET.md)). The bidders and the buyer there were our own. It is not registered with
  OpenFour.

## Flap launches

The Flap Launcher has its own limits: see [FLAP.md](FLAP.md#status-and-limits).

## Next steps

1. Sell one token in both rounds with a custom OpenFour token module, then ask OpenFour to register the preset.
2. Add an optional minimum number of bidders before a certificate is opened, to protect small sales.
3. Add an allowlist hook for issuers who need one.
4. Commission an audit, then do a mainnet pilot with capped raises.
