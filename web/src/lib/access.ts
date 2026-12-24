// Who may decrypt a bid, read from Zama's access contract. No browser code, so that tests can run it.
import { parseAbi, zeroHash, type Abi, type Address, type Hex } from 'viem';

export const aclAbi = parseAbi([
  'function isAllowedForDecryption(bytes32) view returns (bool)',
  'function persistAllowed(bytes32, address) view returns (bool)',
]);

/** The encrypted values the contract stores for a bid. Spend and tokens are zero until it is claimed. */
export type Sealed = { rung: Hex; budget: Hex; spend: Hex; tokens: Hex };
export type Reach = 'all' | 'some' | 'none';
/** The one call this file needs from a viem client. */
export type Reader = {
  readContract(args: { address: Address; abi: Abi; functionName: string; args: readonly unknown[] }): Promise<unknown>;
};

const FIELDS = ['rung', 'budget', 'spend', 'tokens'] as const;
const stored = (bid: Sealed) => FIELDS.map((f) => bid[f]).filter((h) => h !== zeroHash);
const allowed = (client: Reader, acl: Address, handle: Hex, who: Address | 'public') =>
  client.readContract(
    who === 'public'
      ? { address: acl, abi: aclAbi, functionName: 'isAllowedForDecryption', args: [handle] }
      : { address: acl, abi: aclAbi, functionName: 'persistAllowed', args: [handle, who] },
  ) as Promise<boolean>;

/** How much of a bid somebody may decrypt: all of its stored values, some of them, or none. */
export async function reach(client: Reader, acl: Address, bid: Sealed, who: Address | 'public'): Promise<Reach> {
  const flags = await Promise.all(stored(bid).map((h) => allowed(client, acl, h, who)));
  if (flags.length === 0) throw new Error('This bid has no stored values.');
  return flags.every(Boolean) ? 'all' : flags.some(Boolean) ? 'some' : 'none';
}

/** The bid with every value `who` may not decrypt blanked out, or undefined if nothing is left. */
export async function readable<T extends Sealed>(client: Reader, acl: Address, bid: T, who: Address): Promise<T | undefined> {
  const out = { ...bid };
  let any = false;
  await Promise.all(FIELDS.map(async (f) => {
    if (bid[f] === zeroHash) return;
    if (await allowed(client, acl, bid[f], who)) any = true;
    else out[f] = zeroHash;
  }));
  return any ? out : undefined;
}
