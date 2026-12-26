// Small pieces of page logic with no browser or chain code, so tests can run them.

/**
 * The warning shown next to a sale with few bids. With fewer than ten, the three totals a sale
 * publishes after closing can reveal one bidder's budget; with one, they are that bid.
 */
export function fewBidsLabel(bidCount: number, settled: boolean): string | undefined {
  if (bidCount >= 10) return undefined;
  if (bidCount === 0) return 'a lone first bid would not be private';
  if (bidCount === 1) return settled ? 'not private' : 'not private if it stays alone';
  return 'few bids — published totals can reveal a budget';
}
