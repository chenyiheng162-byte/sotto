import { network } from 'hardhat';
import { getAddress, parseEventLogs, type Address, type Hex } from 'viem';

export const USDC = (n: number) => BigInt(Math.round(n * 1e6));

export async function setup() {
  const connection = await network.create();
  const { viem, fhevm, networkHelpers } = connection;
  const wallets = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const usdc = await viem.deployContract('MockUSDC');
  const cusdc = await viem.deployContract('ConfidentialWrapper', [usdc.address]);
  const wrappers = await viem.deployContract('ConfidentialWrapperFactory');
  const factory = await viem.deployContract('SottoFactory', [cusdc.address, wrappers.address]);
  const issuer = wallets[0]!;

  type Wallet = (typeof wallets)[number];
  type Terms = {
    lots: bigint;
    tokensPerLot: bigint;
    minRaise: bigint;
    ladder: bigint[];
    duration?: number;
    opensIn?: number;
    totalSupply?: bigint;
  };

  const now = async () => Number((await publicClient.getBlock()).timestamp);

  async function launch(terms: Terms) {
    const t = await now();
    const hash = await factory.write.launch([
      'Murmur',
      'MURMUR',
      terms.totalSupply ?? 1_000_000_000n,
      {
        lots: terms.lots,
        tokensPerLot: terms.tokensPerLot,
        minRaise: terms.minRaise,
        opensAt: terms.opensIn ? t + terms.opensIn : 0,
        closesAt: t + (terms.opensIn ?? 0) + (terms.duration ?? 3600),
        ladder: terms.ladder,
        metadata: 'test',
      },
    ]);
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const [created] = parseEventLogs({ abi: factory.abi, logs: receipt.logs, eventName: 'SaleCreated' });
    const a = created!.args;
    const sale = await viem.getContractAt('SottoSale', a.sale!);
    const token = await viem.getContractAt('LaunchToken', a.token!);
    const ctoken = await viem.getContractAt('ConfidentialWrapper', a.confidentialToken!);
    return { sale, token, ctoken, receipt };
  }

  type Sale = Awaited<ReturnType<typeof launch>>['sale'];

  async function fund(w: Wallet, amount: bigint, operatorOf?: Address) {
    if (amount > 0n) {
      await usdc.write.mint([w.account.address, amount]);
      await usdc.write.approve([cusdc.address, amount], { account: w.account });
      await cusdc.write.wrap([w.account.address, amount], { account: w.account });
    }
    if (operatorOf) await cusdc.write.setOperator([operatorOf, 2 ** 40], { account: w.account });
  }

  async function seal(sale: Sale, w: Wallet, rung: number, budget: bigint) {
    const input = await fhevm.client.encryptValues({
      values: [
        { type: 'euint8', value: rung },
        { type: 'euint64', value: budget },
      ],
      contractAddress: sale.address,
      userAddress: w.account.address,
    });
    const [r, b] = input.encryptedValues as unknown as [Hex, Hex];
    return [r, b, input.inputProof as Hex] as const;
  }

  async function bid(sale: Sale, w: Wallet, rung: number, budget: bigint) {
    const hash = await sale.write.bid(await seal(sale, w, rung, budget), { account: w.account });
    return publicClient.getTransactionReceipt({ hash });
  }

  async function skipToClose(sale: Sale) {
    const { closesAt } = await sale.read.config();
    await networkHelpers.time.increaseTo(closesAt);
  }

  async function openCertificate(sale: Sale) {
    const handles = await sale.read.certificateHandles();
    const out = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: handles as never });
    const values = (out.clearValues as unknown as { value: number | bigint }[]).map((v) => v.value);
    const proof = out.checkSignaturesArgs.decryptionProof as Hex;
    return { rung: Number(values[0]), at: BigInt(values[1]!), above: BigInt(values[2]!), proof };
  }

  async function settle(sale: Sale) {
    await skipToClose(sale);
    await sale.write.close();
    if ((await sale.read.phase()) === 1) {
      const c = await openCertificate(sale);
      await sale.write.finalize([c.rung, c.at, c.above, c.proof]);
    }
  }

  /** Reads the cleartext behind a handle, bypassing the ACL. Test-only. */
  const peek = (handle: Hex) => (BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle }));
  const balance = async (token: typeof cusdc, who: Address) =>
    BigInt(await peek((await token.read.confidentialBalanceOf([getAddress(who)])) as Hex));

  return {
    connection, viem, fhevm, networkHelpers, wallets, publicClient, usdc, cusdc, wrappers, factory, issuer,
    now, launch, fund, seal, bid, skipToClose, openCertificate, settle, peek, balance,
  };
}
