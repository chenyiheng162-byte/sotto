// Public-network FHE backend, on top of the official @zama-fhe/sdk.
import { ZamaSDK, type GenericStorage } from '@zama-fhe/sdk';
import { bscTestnet, type FheChain } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import type { EIP1193Provider, Hex, PublicClient, WalletClient } from 'viem';

import type { Fhe } from './fhe-types.ts';
import { withNodeFallback } from './page.ts';

type Relayers = Parameters<typeof createConfig>[0]['relayers'];

export function createZamaFhe(options: {
  rpc: string;
  /** Backup node URLs for encryption, tried in turn when a node does not answer. */
  backups: string[];
  /** Node access for decryption. The SDK reads a URL with that one node only; this one can try backups. */
  reads: Pick<EIP1193Provider, 'request'>;
  publicClient: PublicClient;
  wallet?: WalletClient;
  storage: GenericStorage;
  relayer: NonNullable<Relayers>[number];
}): Fhe {
  // Encryption keeps the node as a URL for the SDK's background worker, so it tries each node in
  // turn. Decryption reads through the provider instead, whose transport already has backups.
  const connect = (network: FheChain['network']) => {
    const chain = { ...bscTestnet, network } as FheChain;
    return new ZamaSDK(
      createConfig({
        chains: [chain],
        publicClient: options.publicClient as never,
        walletClient: options.wallet as never,
        storage: options.storage,
        telemetry: 'off',
        relayers: { [chain.id]: options.relayer } as never,
      }),
    );
  };
  const encryptors = new Map<string, ZamaSDK>();
  const encryptor = (url: string) => {
    let sdk = encryptors.get(url);
    if (!sdk) encryptors.set(url, (sdk = connect(url)));
    return sdk;
  };
  let reader: ZamaSDK | undefined;
  const reading = () => (reader ??= connect(options.reads as never));
  return {
    async encryptBid(sale, user, rung, budget) {
      const out = await withNodeFallback([options.rpc, ...options.backups].map((url) => () =>
        encryptor(url).encrypt({
          values: [{ type: 'euint8', value: BigInt(rung) }, { type: 'euint64', value: budget }],
          contractAddress: sale,
          userAddress: user,
        })));
      return { rung: out.encryptedValues[0] as Hex, budget: out.encryptedValues[1] as Hex, proof: out.inputProof as Hex };
    },
    async decryptMine(items) {
      const out = await reading().decryption.decryptValues(
        items.map((i) => ({ encryptedValue: i.handle, contractAddress: i.contract })),
      );
      return Object.fromEntries(items.map((i) => [i.handle, BigInt(out[i.handle] as bigint)]));
    },
    async decryptPublic(handles) {
      const out = await reading().decryption.decryptPublicValues(handles);
      return { values: handles.map((h) => BigInt(out.clearValues[h] as bigint)), proof: out.decryptionProof as Hex };
    },
    dispose: () => { for (const sdk of encryptors.values()) sdk.dispose(); reader?.dispose(); },
  };
}
