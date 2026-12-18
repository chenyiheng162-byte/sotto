// Wallets: any EIP-6963 browser wallet, or a throwaway test wallet kept in this browser.
import { createWalletClient, custom, http, numberToHex, type Address, type EIP1193Provider, type WalletClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { chain, isLocal, rpcUrl } from './chain.ts';

export type Found = { id: string; name: string; icon?: string; provider: EIP1193Provider };
export type Connected = { address: Address; client: WalletClient; label: string; provider?: EIP1193Provider };

export function discoverWallets(onFound: (w: Found) => void): () => void {
  const handler = (event: Event) => {
    const { info, provider } = (event as CustomEvent).detail;
    onFound({ id: info.uuid, name: info.name, icon: info.icon, provider });
  };
  window.addEventListener('eip6963:announceProvider', handler);
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  return () => window.removeEventListener('eip6963:announceProvider', handler);
}

export async function connectInjected(found: Found): Promise<Connected> {
  const [address] = (await found.provider.request({ method: 'eth_requestAccounts' })) as [Address];
  const chainId = numberToHex(chain.id);
  try {
    await found.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
  } catch (error) {
    if ((error as { code?: number }).code !== 4902) throw error;
    await found.provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId, chainName: chain.name, nativeCurrency: chain.nativeCurrency, rpcUrls: [rpcUrl],
        blockExplorerUrls: ['https://testnet.bscscan.com'],
      }],
    });
  }
  const client = createWalletClient({ account: address, chain, transport: custom(found.provider) });
  return { address, client, label: found.name, provider: found.provider };
}

const KEY = 'sotto.testWallet';

/** A key generated and stored in this browser. Fine for free test tokens, wrong for anything else. */
export async function connectTestWallet(): Promise<Connected> {
  let key = localStorage.getItem(KEY) as `0x${string}` | null;
  if (!key) {
    key = generatePrivateKey();
    localStorage.setItem(KEY, key);
  }
  const account = privateKeyToAccount(key);
  const client = createWalletClient({ account, chain, transport: http(rpcUrl) });
  // The FHE SDK asks for signatures by address only, which viem would forward to the RPC node.
  client.signTypedData = ((data: never) => account.signTypedData(data)) as never;
  if (isLocal) {
    await client.request({ method: 'hardhat_setBalance', params: [account.address, '0x8ac7230489e80000'] } as never);
  }
  return { address: account.address, client, label: 'Test wallet' };
}
export const hasTestWallet = () => localStorage.getItem(KEY) !== null;
