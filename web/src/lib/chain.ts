import { createPublicClient, fallback, http, type Address } from 'viem';
import { bscTestnet, hardhat } from 'viem/chains';

import deployments from '../deployments.json';
import type { Reader } from './access.ts';

export type Deployment = {
  usdc: Address; cusdc: Address; factory: Address; curveModule: Address; fromBlock: number;
  /** Written by `npm run flap:testnet`. */
  flap?: { wbnb: Address; cwbnb: Address; portal: Address; factory: Address; launcher: Address };
};

const all = deployments as unknown as Record<string, Deployment>;
/** Local chain only in development, and only when asked for with VITE_CHAIN=local. */
export const isLocal = import.meta.env.DEV && import.meta.env.VITE_CHAIN === 'local';
export const chain = isLocal ? hardhat : bscTestnet;
export const rpcUrl: string =
  import.meta.env.VITE_RPC_URL ?? (isLocal ? 'http://127.0.0.1:8545' : 'https://bsc-testnet.publicnode.com');
/** Reads try these in turn when the first node is down or refuses the browser. Not used on the local chain or with VITE_RPC_URL. */
export const rpcBackups = ['https://data-seed-prebsc-1-s1.bnbchain.org:8545', 'https://data-seed-prebsc-2-s1.bnbchain.org:8545'];
export const deployment: Deployment | undefined = all[String(chain.id)];
export const acl: Address = isLocal
  ? '0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D'
  : '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36';

export const publicClient = createPublicClient({
  chain,
  transport: isLocal || import.meta.env.VITE_RPC_URL ? http(rpcUrl) : fallback([http(rpcUrl), ...rpcBackups.map((u) => http(u))]),
  pollingInterval: isLocal ? 300 : 2500,
  batch: { multicall: !isLocal },
});

/** The same client, for code that does not know the browser setup. */
export const reader = publicClient as unknown as Reader;

const explorer = 'https://testnet.bscscan.com';
export const addressUrl = (a: string) => `${explorer}/address/${a}`;
export const txUrl = (h: string) => `${explorer}/tx/${h}`;
