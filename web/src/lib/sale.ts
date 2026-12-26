import { erc20Abi, zeroHash, type Address, type Hex } from 'viem';

import { factoryAbi, saleAbi } from './abi.ts';
import { readable } from './access.ts';
import { acl, deployment, publicClient, reader } from './chain.ts';

export enum Phase { Bidding, Clearing, Settled, Failed }

/** `SottoSale.SETTLE_GRACE`: how long after closing anyone may void a sale that was not settled. */
export const SETTLE_GRACE = 7 * 86_400;

export type Sale = {
  address: Address;
  issuer: Address;
  token: Address;
  confidentialToken: Address;
  name: string;
  symbol: string;
  lots: bigint;
  lotUnits: bigint;
  minRaise: bigint;
  opensAt: number;
  closesAt: number;
  ladder: readonly bigint[];
  phase: Phase;
  bidCount: number;
  claimedCount: number;
  certificate: { rung: number; price: bigint; demandAt: bigint; demandAbove: bigint; raised: bigint; soldUnits: bigint };
};

export type MyBid = { id: bigint; rung: Hex; budget: Hex; spend: Hex; tokens: Hex; claimed: boolean };
/** Someone else's bid. A value the reader was not given is zero, like one that does not exist yet. */
export type SharedBid = MyBid & { bidder: Address };

export async function listSales(limit = 12): Promise<Sale[]> {
  if (!deployment) return [];
  const addresses = await publicClient.readContract({
    address: deployment.factory, abi: factoryAbi, functionName: 'latestSales', args: [0n, BigInt(limit)],
  });
  return Promise.all(addresses.map(loadSale));
}

export async function loadSale(address: Address): Promise<Sale> {
  const sale = { address, abi: saleAbi } as const;
  const [config, ladder, phase, bidCount, claimedCount, certificate] = await Promise.all([
    publicClient.readContract({ ...sale, functionName: 'config' }),
    publicClient.readContract({ ...sale, functionName: 'ladder' }),
    publicClient.readContract({ ...sale, functionName: 'phase' }),
    publicClient.readContract({ ...sale, functionName: 'bidCount' }),
    publicClient.readContract({ ...sale, functionName: 'claimedCount' }),
    publicClient.readContract({ ...sale, functionName: 'certificate' }),
  ]);
  const token = await publicClient.readContract({
    address: config.saleToken,
    abi: [{ type: 'function', name: 'underlying', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const,
    functionName: 'underlying',
  });
  const [name, symbol] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'name' }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
  ]);
  return {
    address, token, confidentialToken: config.saleToken, name, symbol,
    issuer: config.issuer, lots: config.lots, lotUnits: config.lotUnits, minRaise: config.minRaise,
    opensAt: config.opensAt, closesAt: config.closesAt, ladder, phase, bidCount: Number(bidCount), claimedCount, certificate,
  };
}

export async function myBids(address: Address, bidder: Address): Promise<MyBid[]> {
  const sale = { address, abi: saleAbi } as const;
  const ids = await publicClient.readContract({ ...sale, functionName: 'bidsOf', args: [bidder] });
  return Promise.all(ids.map(async (id) => {
    const b = await publicClient.readContract({ ...sale, functionName: 'getBid', args: [id] });
    return { id, rung: b.rung, budget: b.budget, spend: b.spend, tokens: b.tokens, claimed: b.claimed };
  }));
}

/** How many of the latest bids are searched for ones shared with the connected wallet. */
export const SEARCHED = 100;

/** Other people's bids, among the latest `SEARCHED`, that `viewer` may decrypt at least in part. */
export async function sharedBids(address: Address, bidCount: number, viewer: Address): Promise<SharedBid[]> {
  const ids = Array.from({ length: Math.min(bidCount, SEARCHED) }, (_, i) => BigInt(bidCount - 1 - i));
  const found = await Promise.all(ids.map(async (id) => {
    const b = await publicClient.readContract({ address, abi: saleAbi, functionName: 'getBid', args: [id] });
    if (b.bidder.toLowerCase() === viewer.toLowerCase()) return undefined;
    return readable(reader, acl, {
      id, bidder: b.bidder, rung: b.rung, budget: b.budget, spend: b.spend, tokens: b.tokens, claimed: b.claimed,
    }, viewer);
  }));
  return found.filter((b) => b !== undefined);
}

export const isSet = (handle: Hex) => handle !== zeroHash;
export const target = (sale: Sale, rung: number) => sale.lots * sale.ladder[rung]!;
export const supply = (sale: Sale) => sale.lots * sale.lotUnits;
