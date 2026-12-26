// Pure helpers for talking to an injected wallet. No browser or chain settings in here, so tests can use them directly.
import { formatEther, type EIP1193Provider } from 'viem';

export type ChainSpec = {
  chainId: `0x${string}`;
  chainName: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  rpcUrls: string[];
  blockExplorerUrls: string[];
};

/** Wallets say "this chain is not added" in different ways: code 4902, the same code one level down, or only in words. */
export function chainUnknown(error: unknown): boolean {
  for (let e = error as { code?: unknown; message?: unknown; data?: { originalError?: unknown }; cause?: unknown } | undefined, n = 0; e && n < 6; e = (e.cause ?? e.data?.originalError) as typeof e, n++) {
    if (e.code === 4902) return true;
    if (typeof e.message === 'string' && /unrecognized chain|chain.{0,20}(not|isn.t).{0,20}(added|configured|supported)|try adding the chain/i.test(e.message)) return true;
  }
  return false;
}

/**
 * Puts the wallet on `spec`: switch first, add the chain when the wallet does not know it, then switch again for wallets
 * that only add. Ends by asking the wallet which chain it is on, so a wallet that stayed elsewhere gets a plain message.
 */
export async function putOnChain(provider: EIP1193Provider, spec: ChainSpec): Promise<void> {
  const switchTo = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: spec.chainId }] });
  try {
    await switchTo();
  } catch (error) {
    if (!chainUnknown(error)) throw error;
    await provider.request({ method: 'wallet_addEthereumChain', params: [spec] });
    try { await switchTo(); } catch { /* the check below says what is wrong */ }
  }
  const now = (await provider.request({ method: 'eth_chainId' }).catch(() => spec.chainId)) as string;
  if (BigInt(now) !== BigInt(spec.chainId)) {
    throw new Error(`Your wallet is still on another network. Switch it to ${spec.chainName} and press Connect again.`);
  }
}

/** What to do when the wallet reports a change. Moving to the same chain again changes nothing; anything else signs out. */
export function onWalletEvent(
  event: 'accountsChanged' | 'chainChanged', payload: unknown, wanted: number, account?: string,
): string | undefined {
  if (event === 'chainChanged') {
    let id: bigint;
    try { id = BigInt(payload as string); } catch { id = -1n; }
    return id === BigInt(wanted) ? undefined : 'Your wallet moved to another network, so Sotto signed you out. Connect again to continue.';
  }
  // Some wallets report the account that is already connected.
  if (account && Array.isArray(payload) && String(payload[0]).toLowerCase() === account.toLowerCase()) return undefined;
  return Array.isArray(payload) && payload.length === 0
    ? 'Your wallet is locked or has no account shared with this page, so Sotto signed you out. Connect again to continue.'
    : 'Your wallet switched account, so Sotto signed you out. Connect again to continue.';
}

/** Why a transaction sending `value` cannot be paid for, checked before the wallet is asked to sign. */
export function cannotPay(balance: bigint, value = 0n): string | undefined {
  if (balance > value) return undefined;
  const faucet = 'Get some from a BSC testnet faucet (docs.bnbchain.org lists them), then try again.';
  if (value === 0n) return `This wallet has no tBNB for gas. ${faucet}`;
  return `This step sends ${formatEther(value)} tBNB plus gas, and this wallet holds ${formatEther(balance)}. ${faucet}`;
}

/**
 * Reads what became of a transaction that was already sent. Whatever goes wrong here, the visitor must look it up before
 * pressing again, so a lost connection is not reported as "try again".
 */
export async function afterSend<T>(hash: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (cause) {
    throw new Error(`Your transaction was sent, but the page could not read its result. Look it up on testnet.bscscan.com before pressing the button again: ${hash}`, { cause });
  }
}

/** localStorage can throw when the browser blocks site data. Keep the value in memory then. */
export function safeStorage(read: () => Storage = () => localStorage) {
  const memory = new Map<string, string>();
  return {
    get(key: string): string | null {
      try { return read().getItem(key); } catch { return memory.get(key) ?? null; }
    },
    set(key: string, value: string) {
      try { read().setItem(key, value); } catch { memory.set(key, value); }
    },
  };
}
