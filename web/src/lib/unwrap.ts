// Unwrapping takes two transactions, with a public decryption between them. If the second one was refused or failed, the
// open request is found again and finished instead of starting over. Anyone can move a Flap raise along, so the request
// may come from another browser: it is looked up on chain, and also remembered here for when it is too old for that.
import { parseEventLogs, zeroAddress, zeroHash, type Address, type Hex } from 'viem';

import { wrapperAbi } from './abi.ts';
import { chain, isLocal, publicClient } from './chain.ts';
import { fheFor } from './fhe.ts';
import { whenReady, write } from './tx.ts';
import type { Connected } from './wallet.ts';

const requested = wrapperAbi.find((x) => x.type === 'event' && x.name === 'UnwrapRequested')!;
const SPAN = 10_000n; // the most blocks the public testnet node searches at once
const SPANS = 60; // about three days of BSC blocks

const key = (wrapper: Address, holder: Address) => `sotto.unwrap.${chain.id}.${wrapper}.${holder}`;
/** Storage can be blocked in the browser. Unwrapping still has to work then. */
const storage = (use: (s: Storage) => string | null | void) => {
  try { return use(localStorage) ?? null; } catch { return null; }
};

const isOpen = async (wrapper: Address, id: Hex) =>
  await publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'unwrapRequester', args: [id] }) !== zeroAddress;

/** The oldest request for `holder` made after `since` (seconds) that was never finished. */
async function openRequest(wrapper: Address, holder: Address, since: number): Promise<Hex | undefined> {
  const head = await publicClient.getBlock();
  // Counts 0.4 s a block; BSC takes about 0.45 s, so this starts a little early.
  const back = isLocal ? head.number : BigInt(Math.max(0, Math.ceil((Number(head.timestamp) - since) / 0.4)));
  const spans = Math.min(SPANS, Number(back / SPAN) + 1);
  const ids: Hex[] = [];
  for (let i = spans - 1; i >= 0; i -= 6) {
    const found = await Promise.all(Array.from({ length: Math.min(6, i + 1) }, (_, k) => {
      const toBlock = head.number - BigInt(i - k) * SPAN;
      if (toBlock < 0n) return [];
      const fromBlock = toBlock >= SPAN ? toBlock - SPAN + 1n : 0n;
      return publicClient.getLogs({ address: wrapper, event: requested, args: { receiver: holder }, fromBlock, toBlock });
    }));
    ids.push(...found.flat().map((l) => l.args.unwrapRequestId!));
  }
  for (const id of ids) if (await isOpen(wrapper, id)) return id;
  return undefined;
}

/** Sends `request`, or returns nothing to send if an earlier request for `holder` is still waiting. */
export async function requestUnwrap(
  wrapper: Address, holder: Address, since: number, request: () => Promise<Hex>,
): Promise<{ id: Hex; tx?: Hex }> {
  const saved = storage((s) => s.getItem(key(wrapper, holder))) as Hex | null;
  if (saved && await isOpen(wrapper, saved)) return { id: saved };
  // A node that will not search its logs must not stop a first unwrap.
  const earlier = await openRequest(wrapper, holder, since).catch((e) => void console.warn('Could not look for an open unwrap:', e));
  if (earlier) return { id: earlier };
  const tx = await request();
  const { logs } = await publicClient.getTransactionReceipt({ hash: tx });
  const id = parseEventLogs({ abi: wrapperAbi, logs, eventName: 'UnwrapRequested' })[0]!.args.unwrapRequestId;
  storage((s) => s.setItem(key(wrapper, holder), id));
  return { id, tx };
}

export async function finishUnwrap(wallet: Connected, wrapper: Address, holder: Address, id: Hex): Promise<Hex> {
  const fhe = await fheFor(wallet.client);
  const { values, proof } = await whenReady(() => fhe.decryptPublic([id]));
  const tx = await write(wallet, { address: wrapper, abi: wrapperAbi, functionName: 'finalizeUnwrap', args: [id, values[0]!, proof] });
  storage((s) => s.removeItem(key(wrapper, holder)));
  return tx;
}

// Unwrapping everything leaves a new, encrypted zero behind, which looks like any other balance on chain. The handle it
// leaves is remembered with its request, and while the balance is still that handle nothing is left to unwrap.
const emptied = new Map<string, string>();
const emptiedKey = (wrapper: Address, holder: Address) => `sotto.emptied.${chain.id}.${wrapper}.${holder}`;
export const balanceHandle = (wrapper: Address, holder: Address) =>
  publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'confidentialBalanceOf', args: [holder] });

export async function rememberEmptied(wrapper: Address, holder: Address, request: Hex) {
  const handle = await balanceHandle(wrapper, holder).catch(() => undefined);
  if (!handle) return;
  emptied.set(emptiedKey(wrapper, holder), `${handle}:${request}`);
  try { localStorage.setItem(emptiedKey(wrapper, holder), `${handle}:${request}`); } catch { /* storage is blocked */ }
}

/** Whether this browser saw `handle` left by an unwrap of everything, and that unwrap has since arrived. */
export async function isEmptied(wrapper: Address, holder: Address, handle: Hex): Promise<boolean> {
  let saved = emptied.get(emptiedKey(wrapper, holder));
  try { saved ??= localStorage.getItem(emptiedKey(wrapper, holder)) ?? undefined; } catch { /* storage is blocked */ }
  const [left, request] = saved?.split(':') ?? [];
  if (left !== handle) return false;
  // Until the plain amount has arrived, the button is still what finishes it.
  return await publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'unwrapRequester', args: [request as Hex] }) === zeroAddress;
}

/** Whether there may be a confidential balance left to unwrap. */
export async function hasLeftover(wrapper: Address, holder: Address): Promise<boolean> {
  const handle = await balanceHandle(wrapper, holder);
  return handle !== zeroHash && !await isEmptied(wrapper, holder, handle);
}
