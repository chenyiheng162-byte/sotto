import { createWalletClient, http, type WalletClient } from 'viem';

import { chain, isLocal, publicClient, rpcBackups, rpcUrl } from './chain.ts';
import type { Fhe } from './fhe-types.ts';

const cache = new Map<string, Promise<Fhe>>();

/** One FHE client per account, created on first use because it pulls in several MB of WASM. */
export function fheFor(wallet?: WalletClient): Promise<Fhe> {
  const key = wallet?.account?.address ?? 'public';
  let fhe = cache.get(key);
  if (!fhe) {
    fhe = create(wallet);
    fhe.catch(() => cache.delete(key));
    cache.set(key, fhe);
  }
  return fhe;
}

async function create(wallet?: WalletClient): Promise<Fhe> {
  if (import.meta.env.DEV && isLocal) {
    const { createLocalFhe } = await import('./fhe-local.ts');
    return createLocalFhe(publicClient as never, wallet);
  }
  const [{ createZamaFhe }, { MemoryStorage }, { web }] = await Promise.all([
    import('./fhe-zama.ts'),
    import('@zama-fhe/sdk'),
    import('@zama-fhe/sdk/web'),
  ]);
  // Permits and their transport keys stay in memory: closing the tab forgets them.
  // The SDK always wants a wallet client. Public decryption works with one that has no account.
  const signer = wallet ?? createWalletClient({ chain, transport: http(rpcUrl) });
  return createZamaFhe({
    rpc: rpcUrl, backups: isLocal || import.meta.env.VITE_RPC_URL ? [] : rpcBackups, reads: { request: publicClient.request as never }, publicClient: publicClient as never, wallet: signer, storage: new MemoryStorage(), relayer: web(),
  });
}
