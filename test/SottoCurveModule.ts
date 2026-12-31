import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { encodeAbiParameters, parseAbiParameters, type Address } from 'viem';

import { USDC, setup } from './helpers.js';

void describe('SottoCurveModule (OpenFour curve slot)', async () => {
  const ctx = await setup();
  const { viem, launch, fund, bid, settle, wallets, factory } = ctx;
  const alice = wallets[1]!;
  const TOKEN = '0x00000000000000000000000000000000000000A1' as Address;
  const CORE = '0x00000000000000000000000000000000000000c1' as Address;
  const create = {
    requestId: 1n, name: 'Murmur', symbol: 'MURMUR', maxSupply: 0n, saleAmount: 0n, raiseAmount: 0n,
    quoteAsset: TOKEN, tokenUri: '', tokenParams: '0x', tokenSalt: `0x${'00'.repeat(32)}`,
  } as const;
  const impl = await viem.deployContract('SottoCurveModule', [factory.address]);
  const cloner = await viem.deployContract('CloneHelper');

  async function clone() {
    await cloner.write.clone([impl.address]);
    return viem.getContractAt('SottoCurveModule', await cloner.read.last());
  }
  const encode = (sale: Address, quoteDecimals: number, premium: number) =>
    encodeAbiParameters(parseAbiParameters('address, uint8, uint16'), [sale, quoteDecimals, premium]);
  const trade = (over: object = {}) => ({
    token: TOKEN, trader: alice.account.address, amount: 10n ** 18n, isBuy: true,
    remainingForSale: 10n ** 24n, totalRaised: 0n, timestamp: 0n, proof: '0x' as const, ...over,
  });

  void it('stays shut during the sealed round, then opens at the certified price', async () => {
    const { sale } = await launch({
      lots: 100n, tokensPerLot: 1000n, minRaise: 0n, ladder: [USDC(1), USDC(2), USDC(3)],
    });
    const module = await clone();
    await module.write.init([TOKEN, CORE, create, encode(sale.address, 18, 0), '1.0.0']);
    const plus = await clone();
    await plus.write.init([TOKEN, CORE, create, encode(sale.address, 6, 500), '1.0.0']);

    let r = await module.read.evaluate([trade()]);
    assert.equal(r.executable, false);
    assert.equal(r.reason, 'Sealed round not settled');
    assert.deepEqual(await module.read.evaluateReverse([TOKEN, true, 10n ** 18n, 10n ** 24n, 0n, 0n]), [0n, 0n]);

    await fund(alice, USDC(250), sale.address);
    await bid(sale, alice, 2, USDC(250));
    await settle(sale);

    // 2 USDC per 1000 tokens = 0.002 per token.
    const p = 2n * 10n ** 15n;
    assert.equal(await module.read.getInitialPrice(), p);
    assert.equal(await plus.read.price(), 2100n); // 0.0021 with 6 decimals
    r = await module.read.evaluate([trade({ amount: 5n * 10n ** 18n })]);
    assert.deepEqual([r.executable, r.quoteAmount], [true, 5n * p]);
    r = await module.read.evaluate([trade({ amount: 1n })]);
    assert.equal(r.quoteAmount, 1n); // never rounds down to free
    r = await module.read.evaluate([trade({ isBuy: false })]);
    assert.equal(r.reason, 'Sell not enabled');
    r = await module.read.evaluate([trade({ remainingForSale: 1n })]);
    assert.equal(r.executable, false);
    assert.deepEqual(
      await module.read.evaluateReverse([TOKEN, true, 10n ** 18n, 10n ** 24n, 0n, 0n]),
      [500n * 10n ** 18n, 10n ** 18n],
    );
    await assert.rejects(module.read.evaluate([trade({ token: CORE })]));
    const [tagId, tag] = await module.read.descriptor();
    assert.equal(tag, 'module.curve.sotto_clearing');
    assert.equal(tagId.length, 18);
  });

  void it('ties the raise declared at creation to the sealed round', async () => {
    const { sale } = await launch({ lots: 100n, tokensPerLot: 1000n, minRaise: 0n, ladder: [USDC(1), USDC(2), USDC(3)] });
    const validator = await viem.deployContract('SottoPresetValidator', [factory.address]);
    const params = (at: Address, raiseAmount: bigint) => ({
      name: 'Murmur', symbol: 'MURMUR', tokenUri: '', maxSupply: 0n, saleAmount: 100_000n * 10n ** 18n, raiseAmount,
      quoteAsset: TOKEN, tokenSalt: create.tokenSalt, tokenParams: '0x', vaultParams: '0x',
      curveParams: encode(at, 18, 0), tradeParams: '0x', migrateParams: '0x', customDataParams: '0x',
    }) as const;

    // Before settlement: the top rung, 3 USDC per 1000 tokens.
    await validator.read.validate([1n, params(sale.address, 300n * 10n ** 18n)]);
    await assert.rejects(validator.read.validate([1n, params(sale.address, 200n * 10n ** 18n)]), /RaiseMismatch/);
    await assert.rejects(validator.read.validate([1n, params(CORE, 300n * 10n ** 18n)]), /UnknownSale/);

    await fund(alice, USDC(250), sale.address);
    await bid(sale, alice, 1, USDC(250));
    await settle(sale);
    await validator.read.validate([1n, params(sale.address, 200n * 10n ** 18n)]);
    await assert.rejects(validator.read.validate([1n, params(sale.address, 300n * 10n ** 18n)]), /RaiseMismatch/);
  });

  void it('rejects foreign sales, bad params and re-initialisation', async () => {
    const { sale } = await launch({ lots: 1n, tokensPerLot: 1n, minRaise: 0n, ladder: [1n, 2n] });
    const module = await clone();
    for (const raw of [encode(CORE, 18, 0), encode(sale.address, 19, 0), encode(sale.address, 18, 10_001)]) {
      await viem.assertions.revertWithCustomError(
        module.write.init([TOKEN, CORE, create, raw, '1.0.0']), module, 'InvalidParams');
    }
    const ok = [TOKEN, CORE, create, encode(sale.address, 18, 0), '1.0.0'] as const;
    await module.write.init(ok);
    await assert.rejects(module.write.init(ok));
    await assert.rejects(impl.write.init(ok));
  });

  void it('answers only for the token it was bound to, and needs both addresses at setup', async () => {
    const { sale } = await launch({ lots: 1n, tokensPerLot: 1n, minRaise: 0n, ladder: [1n, 2n] });
    const zero = '0x0000000000000000000000000000000000000000';
    for (const [token, core] of [[zero, CORE], [TOKEN, zero]] as const) {
      const fresh = await clone();
      await viem.assertions.revertWithCustomError(
        fresh.write.init([token, core, create, encode(sale.address, 18, 0), '1.0.0']), fresh, 'InvalidParams');
    }
    const module = await clone();
    await module.write.init([TOKEN, CORE, create, encode(sale.address, 18, 0), '1.0.0']);
    for (const read of [
      () => module.read.evaluate([trade({ token: CORE })]),
      () => module.read.evaluateReverse([CORE, true, 1n, 1n, 0n, 0n]),
      () => module.read.getLastPrice([CORE, 0n, 0n]),
      () => module.read.getLiquiditySnapshot([CORE, 0n, 0n]),
    ]) {
      await viem.assertions.revertWithCustomError(read(), module, 'WrongToken');
    }
  });

  void it('fits every deployed contract under the 24 KB code limit', async () => {
    for (const address of [impl.address, factory.address, ctx.wrappers.address, ctx.cusdc.address,
      await factory.read.saleImplementation()]) {
      const size = ((await ctx.publicClient.getCode({ address }))!.length - 2) / 2;
      assert.ok(size < 24576, `${address}: ${size}`);
    }
  });
});
