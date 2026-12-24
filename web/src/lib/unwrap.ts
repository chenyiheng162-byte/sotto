// Unwrapping takes two transactions, with a public decryption between them. The request id is kept in this browser
// until the second one lands, so a refused or failed second step can be picked up instead of starting over.
import { parseEventLogs, zeroAddress, type Address, type Hex } from 'viem';

import { wrapperAbi } from './abi.ts';
import { chain, publicClient } from './chain.ts';
import { fheFor } from './fhe.ts';
import { whenReady, write } from './tx.ts';
import type { Connected } from './wallet.ts';

const key = (wrapper: Address, holder: Address) => `sotto.unwrap.${chain.id}.${wrapper}.${holder}`;

/** Sends `request`, or returns nothing to send if an earlier request of `holder` is still waiting. */
export async function requestUnwrap(wrapper: Address, holder: Address, request: () => Promise<Hex>): Promise<{ id: Hex; tx?: Hex }> {
  const saved = localStorage.getItem(key(wrapper, holder)) as Hex | null;
  if (saved) {
    const requester = await publicClient.readContract({ address: wrapper, abi: wrapperAbi, functionName: 'unwrapRequester', args: [saved] });
    if (requester !== zeroAddress) return { id: saved };
  }
  const tx = await request();
  const { logs } = await publicClient.getTransactionReceipt({ hash: tx });
  const id = parseEventLogs({ abi: wrapperAbi, logs, eventName: 'UnwrapRequested' })[0]!.args.unwrapRequestId;
  localStorage.setItem(key(wrapper, holder), id);
  return { id, tx };
}

export async function finishUnwrap(wallet: Connected, wrapper: Address, holder: Address, id: Hex): Promise<Hex> {
  const fhe = await fheFor(wallet.client);
  const { values, proof } = await whenReady(() => fhe.decryptPublic([id]));
  const tx = await write(wallet, { address: wrapper, abi: wrapperAbi, functionName: 'finalizeUnwrap', args: [id, values[0]!, proof] });
  localStorage.removeItem(key(wrapper, holder));
  return tx;
}
