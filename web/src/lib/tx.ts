import type { Abi, Address, ContractFunctionArgs, ContractFunctionName, Hex } from 'viem';

import { afterSend, cannotPay } from './browserwallet.ts';
import { chain, publicClient } from './chain.ts';
import { errorText } from './format.ts';
import type { Connected } from './wallet.ts';

/** Throw before the wallet is asked, when the account cannot pay. */
export async function assertCanPay(wallet: Connected, value = 0n): Promise<void> {
  const why = cannotPay(await publicClient.getBalance({ address: wallet.address }), value);
  if (why) throw new Error(why);
}

/** Send a transaction, wait for it, and throw if it reverted. */
export async function write<
  const abi extends Abi,
  name extends ContractFunctionName<abi, 'nonpayable'>,
>(
  wallet: Connected,
  request: { address: Address; abi: abi; functionName: name; args?: ContractFunctionArgs<abi, 'nonpayable', name> },
): Promise<Hex> {
  const call = request as never;
  await assertCanPay(wallet);
  // Estimating first surfaces a revert reason before the wallet asks for a signature.
  const gas = await publicClient.estimateContractGas({ account: wallet.client.account!, ...(request as object) } as never);
  const hash = await wallet.client.writeContract({
    ...(call as object), account: wallet.client.account!, chain, gas: (gas * 12n) / 10n,
  } as never);
  const receipt = await afterSend(hash, () => publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 }));
  if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.');
  return hash;
}

/** Results of encrypted computation can be decrypted a little after the transaction is mined. */
export async function whenReady<T>(action: () => Promise<T>, tries = 15): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await action();
    } catch (error) {
      if (isWalletError(error)) throw error;
      if (i >= tries) {
        throw new Error(`Not decrypted yet (${errorText(error)}). The testnet can take many minutes. Nothing is lost: press the button again later to continue.`, { cause: error });
      }
      console.info('Not decryptable yet, retrying:', error);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

/** Errors from the wallet or the RPC node carry a numeric code. Waiting will not fix those. */
function isWalletError(error: unknown): boolean {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined, n = 0; e && n < 6; e = e.cause as typeof e, n++) {
    if (typeof e.code === 'number') return true;
  }
  return false;
}
