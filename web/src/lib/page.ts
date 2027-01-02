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

/** The name and message of an error and everything it wraps, for telling failures apart. */
function errorChain(error: unknown): string {
  const parts: string[] = [];
  for (let e = error as { name?: string; message?: string; cause?: unknown } | undefined, n = 0; e && n < 6; e = e.cause as typeof e, n++) {
    parts.push(`${e.name ?? ''} ${e.message ?? ''}`);
  }
  return parts.join(' ');
}

/** A failure the Zama SDK itself blames on its relayer, as opposed to the chain node. */
export function isRelayerFailure(error: unknown): boolean {
  return /relayer/i.test(errorChain(error));
}

/** A failure that looks like the chain node not answering, so a backup node is worth trying. */
export function isNodeFailure(error: unknown): boolean {
  if (isRelayerFailure(error)) return false;
  return /RpcRateLimit|HTTP request failed|failed to fetch|fetch failed|networkerror|load failed|timed out|timeout|request took too long|ECONN|socket hang up|\b50[234]\b|rate limit/i
    .test(errorChain(error));
}

/** Tries each attempt in turn while the failure looks like a dead node; any other failure stops at once. */
export async function withNodeFallback<T>(attempts: readonly (() => Promise<T>)[]): Promise<T> {
  let last: unknown;
  for (const [i, attempt] of attempts.entries()) {
    try {
      return await attempt();
    } catch (e) {
      last = e;
      if (i === attempts.length - 1 || !isNodeFailure(e)) throw e;
    }
  }
  throw last;
}

/**
 * Who to blame when a public decryption fails. The SDK's own word wins; otherwise, if the node
 * does not answer a plain read either, the node is blamed instead of the relayer.
 */
export function decryptFailure(error: unknown, nodeAnswers: boolean): 'node' | 'relayer' {
  if (isRelayerFailure(error)) return 'relayer';
  if (isNodeFailure(error) || !nodeAnswers) return 'node';
  return 'relayer';
}

/** Why a typed budget cannot be used, in the same words the bid panel uses. Empty is not an error yet. */
export function budgetProblem(text: string, amount: bigint | undefined, unit: 'USDC' | 'BNB' = 'USDC'): string | undefined {
  if (!text.trim() || amount) return undefined;
  return unit === 'BNB' ? 'Enter an amount such as 0.0015 BNB.' : 'Enter an amount such as 250 or 99.50.';
}

/** Why the raise range of a new sale cannot be used, going by its three amounts. An empty minimum means none. */
export function raiseProblem(low: bigint | undefined, high: bigint | undefined, min: bigint | undefined): string | undefined {
  // An amount that could not be read is said to be that, not compared as if it were a number.
  if (low === undefined || high === undefined || min === undefined) return 'Enter raise amounts such as 800 or 1500.50.';
  if (low === 0n || high <= low) return 'The highest raise must be above the lowest.';
  if (min > high) return 'The minimum raise cannot be above the highest raise.';
  return undefined;
}

export type ShieldStep = 'mint' | 'approve' | 'wrap';

/**
 * Which steps of getting confidential tokens still need doing. A retry after a partial failure
 * must not mint or wrap a second time: what is already in the wallet, or already allowed to the
 * wrapper, is used as it stands.
 */
export function shieldSteps(balance: bigint, allowance: bigint, value: bigint): ShieldStep[] {
  if (balance >= value && allowance >= value) return ['wrap'];
  if (balance >= value) return ['approve', 'wrap'];
  return ['mint', 'approve', 'wrap'];
}

/** How long after bidding closes a sale may go uncertified before anyone may void it (the contract's SETTLE_GRACE). */
export const SETTLE_GRACE_SECONDS = 7 * 86_400;
/** How long after bidding closes a Flap launch may wait before anyone may abort it (the Launcher's LAUNCH_GRACE). */
export const LAUNCH_GRACE_SECONDS = 14 * 86_400;

export const voidReady = (closesAt: number, now: number) => now >= closesAt + SETTLE_GRACE_SECONDS;
export const abortReady = (closesAt: number, now: number) => now >= closesAt + LAUNCH_GRACE_SECONDS;
/** The UTC date a grace period ends, for telling people when a refund button starts working. */
export const graceEnds = (closesAt: number, grace: number) =>
  new Date((closesAt + grace) * 1000).toISOString().slice(0, 10);

/** A time of day in UTC, as both the audit and access panels print it. */
export const utcTime = (at: Date) => `${at.toISOString().slice(11, 19)} UTC`;

export type Route = 'home' | 'launch' | 'flap' | 'flap-launch' | 'sale' | 'replay' | 'how' | 'missing';

/** Which page a hash route means. Anything unrecognised is missing, not silently the home page. */
export function routeOf(parts: readonly string[]): Route {
  const [page, param, ...rest] = parts;
  const address = param !== undefined && /^0x[0-9a-fA-F]{40}$/.test(param);
  if (rest.length > 0) return 'missing';
  if (!page) return param === undefined ? 'home' : 'missing';
  if (page === 'sale') return address ? 'sale' : 'missing';
  if (page === 'flap') return param === undefined ? 'flap' : address ? 'flap-launch' : 'missing';
  if (page === 'launch' || page === 'replay' || page === 'how') return param === undefined ? page : 'missing';
  return 'missing';
}
