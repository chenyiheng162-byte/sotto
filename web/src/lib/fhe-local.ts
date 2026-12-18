// Local-development FHE backend: talks to the cleartext FHEVM stack of `npm run chain`.
// Nothing is really encrypted here. Public networks never load this file.
import { defineFhevmChain } from '@fhevm/sdk/chains';
import { hasFhevmRuntimeConfig, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import { createFhevmCleartextClient } from '@fhevm/sdk/viem/cleartext';
import type { Address, Hex, PublicClient, WalletClient } from 'viem';

import type { Fhe } from './fhe-types.ts';

const localChain = defineFhevmChain({
  id: 31337,
  fhevm: {
    contracts: {
      acl: { address: '0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D' },
      inputVerifier: { address: '0x36772142b74871f255CbD7A3e89B401d3e45825f' },
      kmsVerifier: { address: '0x901F8942346f7AB3a01F6D7613119Bca447Bb030' },
      protocolConfig: { address: '0x44aA028fd264C76BF4A8f8B4d8A5272f6AE25CAc' },
    },
    relayerUrl: 'http://localhost:8545',
    gateway: {
      id: 100733346448153,
      contracts: {
        decryption: { address: '0xEaaA2FC6BC259dF015Aa7Dc8e59e0B67df622721' },
        inputVerification: { address: '0x6189F6c0c3E40B4a3c72ec86262295D78d845297' },
      },
    },
  },
});

type Plain = { value: unknown };

export async function createLocalFhe(publicClient: PublicClient, wallet?: WalletClient): Promise<Fhe> {
  if (!hasFhevmRuntimeConfig()) setFhevmRuntimeConfig({});
  const client = createFhevmCleartextClient({ publicClient: publicClient as never, chain: localChain });
  await client.ready;
  return {
    async encryptBid(sale, user, rung, budget) {
      const out = await client.encryptValues({
        values: [{ type: 'euint8', value: rung }, { type: 'euint64', value: budget }],
        contractAddress: sale,
        userAddress: user,
      });
      const [a, b] = out.encryptedValues as unknown as [Hex, Hex];
      return { rung: a, budget: b, proof: out.inputProof as Hex };
    },
    async decryptMine(items) {
      if (!wallet?.account) throw new Error('Connect a wallet first');
      const transportKeyPair = await client.generateTransportKeyPair();
      const contracts = [...new Set(items.map((i) => i.contract))];
      const { timestamp } = await publicClient.getBlock();
      const signedPermit = await client.signLegacyDecryptionPermit({
        contractAddresses: contracts,
        // Tests move the chain clock forward; the SDK checks the wall clock.
        startTimestamp: Math.min(Number(timestamp), Math.floor(Date.now() / 1000)) - 60,
        durationSeconds: 30 * 86_400,
        signerAddress: wallet.account.address,
        signer: wallet as never,
        transportKeyPair,
      });
      const result: Record<Hex, bigint> = {};
      for (const contractAddress of contracts as Address[]) {
        const handles = items.filter((i) => i.contract === contractAddress).map((i) => i.handle);
        const values = (await client.decryptValues({
          encryptedValues: handles as never,
          contractAddress,
          transportKeyPair,
          signedPermit,
        })) as unknown as Plain[];
        handles.forEach((h, i) => (result[h] = BigInt(values[i]!.value as bigint)));
      }
      return result;
    },
    async decryptPublic(handles) {
      const out = await client.decryptPublicValuesWithSignatures({ encryptedValues: handles as never });
      return {
        values: (out.clearValues as unknown as Plain[]).map((v) => BigInt(v.value as bigint)),
        proof: out.checkSignaturesArgs.decryptionProof as Hex,
      };
    },
    dispose() {},
  };
}
