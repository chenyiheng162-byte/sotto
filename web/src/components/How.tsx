export function How() {
  return (
    <article className="prose">
      <h1>How a Sotto sale works</h1>
      <h2>One price, set by sealed bids</h2>
      <p>
        The issuer publishes a price ladder. You pick the highest rung you would pay and a budget. When the sale closes,
        the contract finds the highest rung where the budgets at that rung and above buy the whole supply. Everyone who
        wins pays that one price, even if they were willing to pay more.
      </p>
      <p>
        If bids above the clearing price cover the supply, they split it in proportion to budget and bids at that price
        get nothing. Otherwise the higher bids fill first and bids at the clearing price split the rest by budget.
        Bids below it get everything back. If demand never covers the supply, everyone is filled at the lowest price and
        the unsold tokens go back to the issuer. If the raise would be below the minimum that the issuer set, nothing is
        sold and every bid is refunded.
      </p>
      <h2>What is private, and who can decrypt it</h2>
      <table>
        <thead><tr><th scope="col">Information</th><th scope="col">Who can see it</th></tr></thead>
        <tbody>
          <tr><td>Your limit price, budget, fill and refund</td><td>You, and anyone you choose to show a bid to</td></tr>
          <tr><td>The demand at every other price</td><td>Nobody. The issuer can’t see it either</td></tr>
          <tr><td>The clearing price, and the demand at and above it</td><td>Everyone, after the sale closes</td></tr>
          <tr><td>That your address placed a bid, and when</td><td>Everyone</td></tr>
          <tr><td>Moves between public USDC and private cUSDC</td><td>Everyone, with the amount</td></tr>
        </tbody>
      </table>
      <p>
        The last row matters. If you turn exactly 250 USDC private and bid a minute later, people will guess your budget.
        Use a round amount that is larger than your bid.
      </p>
      <h2>Why you can trust the result</h2>
      <p>
        After closing, three numbers are decrypted by the Zama key-management network and signed. The contract checks the
        signatures and the pricing rule before it pays anyone. You can repeat the check on a settled sale’s page.
      </p>
      <p>
        The check shows that the rule was applied to those numbers. That the two totals really are the sums of the bids
        rests on the Zama Protocol. Publishing them, and not only the price, is what lets bids at the clearing price share
        in proportion, each claimed on its own.
      </p>
      <h2>What it does not protect against</h2>
      <ul>
        <li>An issuer can bid on their own sale from other wallets to push the price up. The money comes back to them, so this is cheap to do.</li>
        <li>With very few bids, the three published numbers can say a lot about one bidder. With one bid, they give it away.</li>
        <li>Privacy rests on the Zama key holders not colluding past their threshold.</li>
      </ul>
    </article>
  );
}
