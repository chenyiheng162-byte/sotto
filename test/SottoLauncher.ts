import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { encodeAbiParameters, getAddress, parseEther, type Address, type Hex } from 'viem';

const DEAD = '0x000000000000000000000000000000000000dEaD';
// NotHub(address). Hardhat does not decode this inherited error, so match the selector too.
const NOT_HUB = /NotHub|0x727fe12b/;
const NOT_GUARDIAN = /NotGuardian|0xa252c151/;
const GUARDIAN_SLOT = 19;
const LOTS = 1000n;
const RATE = 10n ** 12n; // wei per confidential WBNB base unit
const TOKENS_FOR_SALE = 1_000_000_000n;
const TPL = TOKENS_FOR_SALE / LOTS;
const GRACE = 14 * 24 * 3600;
const PHASE_SETTLED = 2;
const PHASE_FAILED = 3;

/** Matches `SottoLauncherFactory.LaunchForm`, in schema order. */
const FORM = [
  {
    type: 'tuple',
    components: [
      { name: 'name', type: 'string' },
      { name: 'symbol', type: 'string' },
      { name: 'meta', type: 'string' },
      { name: 'tokensForSale', type: 'uint256' },
      { name: 'floorRaise', type: 'uint256' },
      { name: 'ceilingRaise', type: 'uint256' },
      { name: 'priceSteps', type: 'uint16' },
      { name: 'minRaise', type: 'uint256' },
      { name: 'closesAt', type: 'uint256' },
    ],
  },
] as const;

/** `quoted`: the pay token wraps an ERC-20 quote token instead of WBNB. The stand-in quote token is a second
 *  MockWBNB (18 decimals, like Flap's test dollar), so the same funding helpers work in both modes. */
async function setup(quoted = false) {
  const connection = await network.create();
  const { viem, fhevm, networkHelpers } = connection;
  const wallets = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const native = await viem.deployContract('MockWBNB');
  const wbnb = quoted ? await viem.deployContract('MockWBNB') : native; // the asset under the pay token
  const wrappers = await viem.deployContract('ConfidentialWrapperFactory');
  await wrappers.write.getOrCreate([wbnb.address]);
  const cwbnb = await viem.getContractAt('ConfidentialWrapper', await wrappers.read.wrapperOf([wbnb.address]));
  const sottoFactory = await viem.deployContract('SottoFactory', [cwbnb.address, wrappers.address]);
  const portal = await viem.deployContract('MockPoolPortal');
  const guardian = wallets[GUARDIAN_SLOT]!;
  if (quoted) await portal.write.setQuote([wbnb.address, true, false]);
  const factory = await viem.deployContract(quoted ? 'SottoQuoteLauncherFactoryHarness' : 'SottoLauncherFactoryHarness', [
    sottoFactory.address,
    native.address,
    portal.address,
    guardian.account.address,
  ]);
  const creator = wallets[0]!;
  type Wallet = (typeof wallets)[number];

  const now = async () => Number((await publicClient.getBlock()).timestamp);
  const form = async (over: Partial<Record<string, unknown>> = {}) => ({
    name: 'Murmur',
    symbol: 'MURMUR',
    meta: 'bafy-test',
    tokensForSale: TOKENS_FOR_SALE,
    floorRaise: parseEther('1'),
    ceilingRaise: parseEther('4'),
    priceSteps: 4,
    minRaise: 0n,
    closesAt: BigInt((await now()) + 3600),
    ...over,
  });
  const encode = (f: Awaited<ReturnType<typeof form>>) => encodeAbiParameters(FORM, [f as never]);

  async function open(over: Partial<Record<string, unknown>> = {}) {
    const args = [factory.address, encode(await form(over))] as const;
    const { result } = await portal.simulate.newLauncher(args, { account: creator.account.address });
    await portal.write.newLauncher(args, { account: creator.account });
    const launcher = await viem.getContractAt('SottoLauncher', result);
    const sale = await viem.getContractAt('SottoSale', await launcher.read.sale());
    const voucher = await viem.getContractAt('LaunchToken', await launcher.read.voucher());
    const config = await sale.read.config();
    const cvoucher = await viem.getContractAt('ConfidentialWrapper', config.saleToken);
    return { launcher, sale, voucher, cvoucher };
  }
  type Launch = Awaited<ReturnType<typeof open>>;

  /** Wraps `budget` wei into confidential WBNB and places a sealed bid. */
  async function bid({ sale }: Launch, w: Wallet, rung: number, budget: bigint) {
    if (quoted) await networkHelpers.setBalance(w.account.address, budget + parseEther('100'));
    await wbnb.write.deposit({ account: w.account, value: budget });
    await wbnb.write.approve([cwbnb.address, budget], { account: w.account });
    await cwbnb.write.wrap([w.account.address, budget], { account: w.account });
    await cwbnb.write.setOperator([sale.address, 2 ** 40], { account: w.account });
    const input = await fhevm.client.encryptValues({
      values: [
        { type: 'euint8', value: rung },
        { type: 'euint64', value: budget / RATE },
      ],
      contractAddress: sale.address,
      userAddress: w.account.address,
    });
    const [r, b] = input.encryptedValues as unknown as [Hex, Hex];
    await sale.write.bid([r, b, input.inputProof as Hex], { account: w.account });
  }

  async function settle({ sale }: Launch) {
    await networkHelpers.time.increaseTo((await sale.read.config()).closesAt);
    await sale.write.close();
    const handles = await sale.read.certificateHandles();
    const out = await fhevm.client.decryptPublicValuesWithSignatures({ encryptedValues: handles as never });
    const [rung, at, above] = (out.clearValues as unknown as { value: number | bigint }[]).map((v) => BigInt(v.value));
    await sale.write.finalize([Number(rung), at!, above!, out.checkSignaturesArgs.decryptionProof as Hex]);
  }

  /** Completes an unwrap the way anyone can: fetch the signed cleartext and hand it to the wrapper. */
  async function finalizeUnwrap(wrapper: typeof cwbnb, requestId: Hex) {
    const out = await fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: requestId });
    await wrapper.write.finalizeUnwrap([requestId, out.clearValue, out.checkSignaturesArgs.decryptionProof as Hex]);
  }

  async function unwrapProceeds({ launcher }: Launch) {
    const { result } = await launcher.simulate.unwrapProceeds();
    const hash = await launcher.write.unwrapProceeds();
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const [event] = await launcher.getEvents.ProceedsUnwrapping({}, { fromBlock: receipt.blockNumber });
    void result; // a simulated handle differs from the mined one, so read the event
    await finalizeUnwrap(cwbnb, event!.args.unwrapRequestId!);
  }

  const peek = (handle: Hex) => (BigInt(handle) === 0n ? 0n : fhevm.cleartextDb.readUint64({ euint64: handle }));
  const cbalance = async (token: typeof cwbnb, who: Address) =>
    BigInt(await peek((await token.read.confidentialBalanceOf([getAddress(who)])) as Hex));

  /** A winner claims, unwraps their confidential voucher and approves the Launcher. Returns the amount. */
  async function voucherOf(l: Launch, bidId: bigint, w: Wallet) {
    await l.sale.write.claim([bidId]);
    const handle = (await l.cvoucher.read.confidentialBalanceOf([w.account.address])) as Hex;
    if (BigInt(handle) === 0n || (await peek(handle)) === 0n) return 0n;
    const hash = await l.cvoucher.write.unwrap([w.account.address, w.account.address, handle], { account: w.account });
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const [event] = await l.cvoucher.getEvents.UnwrapRequested({}, { fromBlock: receipt.blockNumber });
    await finalizeUnwrap(l.cvoucher, event!.args.unwrapRequestId!);
    const amount = await l.voucher.read.balanceOf([w.account.address]);
    await l.voucher.write.approve([l.launcher.address, amount], { account: w.account });
    return amount;
  }

  return {
    connection, viem, fhevm, networkHelpers, wallets, publicClient, wbnb, native, wrappers, cwbnb, sottoFactory, portal,
    guardian, factory, creator, now, form, encode, open, bid, settle, unwrapProceeds, voucherOf, cbalance,
  };
}

const salt = `0x${'11'.repeat(32)}` as Hex;

void describe('SottoLauncher: a sealed-bid raise on Flap Pool Launch', async () => {
  const ctx = await setup();
  const { wallets, open, bid, settle, unwrapProceeds, voucherOf, wbnb, portal, viem, networkHelpers } = ctx;
  const [ada, ben, cleo, dov] = wallets.slice(1, 5) as [(typeof wallets)[number], ...(typeof wallets)[number][]];
  const e = parseEther;

  /** Ladder 0.001 / 0.002 / 0.003 / 0.004 BNB per lot. Oversubscribed, so it clears at 0.002. */
  async function soldOut() {
    const l = await open();
    await bid(l, ada!, 3, e('1.5'));
    await bid(l, ben!, 1, e('1'));
    await bid(l, cleo!, 0, e('2'));
    await settle(l);
    return l;
  }

  void it('opens the sale through the Portal with a ladder and a Flap description', async () => {
    const l = await open({ name: 'Mur"mur' });
    assert.deepEqual(await l.sale.read.ladder(), [1000n, 2000n, 3000n, 4000n]);
    const config = await l.sale.read.config();
    assert.equal(config.issuer, getAddress(l.launcher.address));
    assert.equal(await l.voucher.read.balanceOf([l.sale.address]), TOKENS_FOR_SALE * 10n ** 18n);
    assert.equal(await l.launcher.read.creator(), getAddress(ctx.creator.account.address));
    const d = JSON.parse(await portal.read.lastDescription()) as Record<string, unknown>;
    assert.equal(d.v, 1);
    assert.equal(d.name, 'Mur"mur');
    assert.equal(d.symbol, 'MURMUR');
    assert.equal(d.quoteToken, '0x0000000000000000000000000000000000000000');
    assert.equal(d.targetRaise, String(e('1')));
    assert.equal(d.poolTokenRatio, String(e('0.5')));
  });

  void it('seeds the pool with the raise at the certified price and redeems vouchers 1:1', async () => {
    const l = await soldOut();
    const c = await l.sale.read.certificate();
    assert.equal(c.price, 2000n);
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    assert.equal(quote, (c.raised - 3n) * RATE); // one base unit per bid stays with the sale
    assert.equal(await wbnb.read.balanceOf([l.launcher.address]), quote);

    await l.launcher.write.launch([salt], { account: dov!.account });
    assert.equal(await l.launcher.read.stage(), 1);
    assert.equal(await portal.read.poolQuote(), quote);
    const poolToken = await portal.read.poolToken();
    const clearing = c.price * RATE; // wei per lot
    // The opening price quote / poolToken is the certified one, never below it.
    assert.ok(quote * TPL * 10n ** 18n >= clearing * poolToken);
    assert.ok(quote * TPL * 10n ** 18n - clearing * poolToken < clearing);
    assert.equal(await portal.read.totalSupply(), 2n * TOKENS_FOR_SALE * 10n ** 18n);
    assert.equal(await portal.read.lastSalt(), salt);
    assert.equal(await portal.read.lastExtensionData(), encodeAbiParameters([{ type: 'address' }], [ctx.creator.account.address]));

    const token = await viem.getContractAt('LaunchToken', await l.launcher.read.token());
    const sold = c.soldUnits * RATE;
    assert.equal(await token.read.balanceOf([l.launcher.address]), sold);
    assert.equal(await token.read.balanceOf([DEAD]), 2n * TOKENS_FOR_SALE * 10n ** 18n - poolToken - sold);

    let redeemed = 0n;
    for (const [id, w] of [ada!, ben!, cleo!].entries()) {
      const amount = await voucherOf(l, BigInt(id), w!);
      if (amount === 0n) continue;
      await l.launcher.write.redeem([amount], { account: w!.account });
      assert.equal(await token.read.balanceOf([w!.account.address]), amount);
      redeemed += amount;
    }
    assert.ok(redeemed > 0n && redeemed <= sold && sold - redeemed < 10n ** 15n);
    // Cleo bid below the clearing price: no vouchers, and her WBNB came back.
    assert.equal(await ctx.cbalance(ctx.cwbnb, cleo!.account.address) >= e('2') / RATE, true);
  });

  void it('launches an undersubscribed sale with exactly what was bid', async () => {
    const l = await open();
    await bid(l, ada!, 2, e('0.4'));
    await settle(l);
    await unwrapProceeds(l);
    const c = await l.sale.read.certificate();
    assert.equal(c.price, 1000n);
    assert.equal(await l.launcher.read.proceeds(), e('0.4'));
    await l.launcher.write.launch([salt]);
    assert.equal(await portal.read.poolQuote(), e('0.4'));
    assert.equal(await portal.read.poolToken(), c.soldUnits * RATE);
  });

  void it('enforces the order: settle, unwrap, launch once, then redeem', async () => {
    const l = await open();
    await bid(l, ada!, 3, e('2'));
    await assert.rejects(l.launcher.write.launch([salt]), /SaleNotSettled/);
    await assert.rejects(l.launcher.write.unwrapProceeds(), /SaleNotSettled/);
    await assert.rejects(l.launcher.write.redeem([1n]), /WrongStage/);
    await settle(l);
    await assert.rejects(l.launcher.write.launch([salt]), /ProceedsMissing/);
    await unwrapProceeds(l);
    await l.launcher.write.launch([salt]);
    await assert.rejects(l.launcher.write.launch([salt]), /WrongStage/);
    await assert.rejects(l.launcher.write.abort({ account: ctx.guardian.account }), /WrongStage/);
    await assert.rejects(l.launcher.write.redeem([0n]), /NothingToRedeem/);
  });

  void it('keeps the raise when the Portal launches without handing over the token', async () => {
    const l = await soldOut();
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    await portal.write.setSilent([true]);
    await assert.rejects(l.launcher.write.launch([salt]), /UnexpectedDistribution/);
    await portal.write.setSilent([false]);
    assert.equal(await l.launcher.read.stage(), 0);
    assert.equal(await wbnb.read.balanceOf([l.launcher.address]), quote);
  });

  void it('will not set up a Launcher with no Portal or no creator', async () => {
    const { factory, guardian, creator, sottoFactory, publicClient } = ctx;
    const helper = await viem.deployContract('CloneHelper');
    await helper.write.clone([await factory.read.launcherImplementation()]);
    const clone = await viem.getContractAt('SottoLauncher', await helper.read.last());
    const config = {
      name: 'x', symbol: 'x', meta: '', tokensPerLot: 1n, minRaise: 0n, ladder: [1n, 2n],
      closesAt: Number((await publicClient.getBlock()).timestamp) + 3600,
      quoteToken: '0x0000000000000000000000000000000000000000' as const,
    };
    const zero = '0x0000000000000000000000000000000000000000' as const;
    for (const [hub, who] of [[zero, creator.account.address], [portal.address, zero]] as const) {
      await assert.rejects(
        clone.write.initialize([hub, guardian.account.address, who, sottoFactory.address, wbnb.address, config]),
        /InvalidConfig/,
      );
    }
  });

  void it('ignores donated WBNB when pricing the pool and refuses stray BNB', async () => {
    const l = await soldOut();
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    await wbnb.write.deposit({ account: dov!.account, value: e('5') });
    await wbnb.write.transfer([l.launcher.address, e('5')], { account: dov!.account });
    await l.launcher.write.launch([salt]);
    assert.equal(await portal.read.poolQuote(), quote);
    await assert.rejects(dov!.sendTransaction({ to: l.launcher.address, value: 1n }), /UnexpectedNative/);
  });

  void it('refuses a distribution callback outside its own launch', async () => {
    const l = await soldOut();
    const call = [wbnb.address, 1n, '0x', salt] as const;
    await assert.rejects(l.launcher.write.initializeDistribution(call, { account: dov!.account }), NOT_HUB);
    await networkHelpers.impersonateAccount(portal.address);
    await networkHelpers.setBalance(portal.address, e('1'));
    const hub = await viem.getWalletClient(portal.address);
    await assert.rejects(l.launcher.write.initializeDistribution(call, { account: hub.account }), /UnexpectedDistribution/);
  });

  void it('refunds voucher holders pro rata if the launch never goes through', async () => {
    const l = await soldOut();
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    await portal.write.setRejecting([true]);
    await assert.rejects(l.launcher.write.launch([salt]), /rejected/);
    assert.equal(await l.launcher.read.stage(), 0);
    assert.equal(await wbnb.read.balanceOf([l.launcher.address]), quote);
    await assert.rejects(l.launcher.write.abort(), /GraceNotOver/);

    await networkHelpers.time.increaseTo((await l.launcher.read.closesAt()) + GRACE);
    await l.launcher.write.abort({ account: dov!.account });
    await portal.write.setRejecting([false]);
    await assert.rejects(l.launcher.write.launch([salt]), /WrongStage/);

    const supply = await l.launcher.read.refundSupply();
    let paid = 0n;
    for (const [id, w] of [ada!, ben!, cleo!].entries()) {
      const amount = await voucherOf(l, BigInt(id), w!);
      if (amount === 0n) continue;
      const before = await wbnb.read.balanceOf([w!.account.address]);
      await l.launcher.write.redeem([amount], { account: w!.account });
      const got = (await wbnb.read.balanceOf([w!.account.address])) - before;
      assert.equal(got, (amount * quote) / supply);
      paid += got;
    }
    assert.ok(paid <= quote && quote - paid < 10n ** 13n);
    await assert.rejects(l.launcher.write.redeem([1n], { account: dov!.account }), /NothingToRedeem|InsufficientAllowance/);
  });

  void it('lets the Flap Guardian open refunds early, and nothing else', async () => {
    const l = await soldOut();
    await assert.rejects(l.launcher.write.abort({ account: ctx.guardian.account }), /ProceedsMissing/);
    await unwrapProceeds(l);
    await assert.rejects(l.launcher.write.abort({ account: ctx.creator.account }), /GraceNotOver/);
    await l.launcher.write.abort({ account: ctx.guardian.account });
    assert.equal(await l.launcher.read.stage(), 2);
    assert.equal(await wbnb.read.balanceOf([ctx.guardian.account.address]), 0n);
  });

  void it('never launches a sale that missed its minimum, and bidders get everything back', async () => {
    const l = await open({ minRaise: e('3') });
    await bid(l, ada!, 3, e('1'));
    const before = await ctx.cbalance(ctx.cwbnb, ada!.account.address);
    await settle(l);
    assert.equal(await l.sale.read.phase(), PHASE_FAILED);
    assert.notEqual(PHASE_FAILED, PHASE_SETTLED);
    await assert.rejects(l.launcher.write.launch([salt]), /SaleNotSettled/);
    await l.sale.write.claim([0n]);
    assert.equal((await ctx.cbalance(ctx.cwbnb, ada!.account.address)) - before, e('1') / RATE);
  });

  void it('validates the creation form and keeps the factory Portal-only', async () => {
    const { factory, form, encode, creator, guardian, sottoFactory } = ctx;
    const create = (data: Hex, value = 0n) =>
      portal.write.newLauncher([factory.address, data], { account: creator.account, value });
    for (const bad of [
      { tokensForSale: TOKENS_FOR_SALE + 1n },
      { tokensForSale: 0n },
      { tokensForSale: 6n * 10n ** 14n },
      { floorRaise: e('4') },
      { floorRaise: 0n },
      { priceSteps: 1 },
      { priceSteps: 17 },
      { minRaise: e('5') },
      { closesAt: 1n },
      { name: '' },
      { symbol: '' },
    ]) {
      await assert.rejects(create(encode(await form(bad))), `${Object.keys(bad)}`);
    }
    // A deadline past uint48 would otherwise be cut down to one the sale accepts.
    await assert.rejects(create(encode(await form({ closesAt: 2n ** 48n + BigInt((await ctx.now()) + 3600) }))), /InvalidForm/);
    // Lot prices past uint64 would otherwise wrap round to an ordinary looking ladder.
    const wrap = 2n ** 64n;
    const unit = RATE * LOTS;
    await assert.rejects(
      create(encode(await form({ floorRaise: (wrap + 1000n) * unit, ceilingRaise: (wrap + 4000n) * unit }))),
      /InvalidForm/,
    );
    const good = encode(await form());
    await assert.rejects(create(good, 1n), /InvalidForm/);
    await assert.rejects(factory.write.newLauncher([creator.account.address, good]), NOT_HUB);
    await assert.rejects(factory.read.upgradeVaultImplementation([factory.address]), NOT_GUARDIAN);
    await assert.rejects(
      factory.read.upgradeVaultImplementation([factory.address], { account: guardian.account.address }),
      /NotImmutable/,
    );
    assert.equal(await factory.read.factorySpecVersion(), 'lf-v1');
    const schema = await factory.read.launcherDataSchema();
    assert.deepEqual(schema.fields.map((f) => f.name), FORM[0].components.map((c) => c.name));

    const impl = await viem.getContractAt('SottoLauncher', await factory.read.launcherImplementation());
    const config = {
      name: 'x', symbol: 'x', meta: '', tokensPerLot: 1n, minRaise: 0n, closesAt: 2 ** 40, ladder: [1n, 2n], quoteToken: '0x0000000000000000000000000000000000000000' as const,
    };
    await assert.rejects(
      impl.write.initialize([portal.address, guardian.account.address, creator.account.address,
        sottoFactory.address, wbnb.address, config]),
      /InvalidInitialization|0xf92ee8a9/,
    );
    const usdc = await viem.deployContract('MockUSDC');
    await assert.rejects(
      viem.deployContract('SottoLauncherFactory', [sottoFactory.address, usdc.address]),
      /PayTokenNotWrappedNative/,
    );
  });
});

void describe('SottoLauncher priced in an ERC-20 quote token', async () => {
  const ctx = await setup(true);
  const { wallets, open, bid, settle, unwrapProceeds, voucherOf, wbnb: quoteAsset, portal, viem, networkHelpers } = ctx;
  const [ada, ben, cleo, dov] = wallets.slice(1, 5) as [(typeof wallets)[number], ...(typeof wallets)[number][]];
  const e = parseEther;

  /** Raise 3000 to 12000, four prices; the bids cover the supply at the second one. */
  async function soldOut() {
    const l = await open({ floorRaise: e('3000'), ceilingRaise: e('12000'), minRaise: e('3000') });
    await bid(l, ada!, 3, e('4500'));
    await bid(l, ben!, 1, e('3000'));
    await bid(l, cleo!, 0, e('6000'));
    await settle(l);
    return l;
  }

  void it('describes the Launcher with the quote token and pays the pool in it', async () => {
    const l = await soldOut();
    const d = JSON.parse(await portal.read.lastDescription()) as Record<string, unknown>;
    assert.equal(d.quoteToken, quoteAsset.address.toLowerCase());
    assert.equal(d.targetRaise, String(e('3000')));
    assert.equal(await l.launcher.read.quoteToken(), getAddress(quoteAsset.address));
    const c = await l.sale.read.certificate();
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    assert.equal(quote, (c.raised - 3n) * RATE);

    await l.launcher.write.launch([salt], { account: dov!.account });
    assert.equal(await portal.read.lastQuoteToken(), getAddress(quoteAsset.address));
    assert.equal(await portal.read.poolQuote(), quote);
    assert.equal(await quoteAsset.read.balanceOf([portal.address]), quote);
    assert.equal(await quoteAsset.read.balanceOf([l.launcher.address]), 0n);
    assert.equal(await quoteAsset.read.allowance([l.launcher.address, portal.address]), 0n);
    const poolToken = await portal.read.poolToken();
    const clearing = c.price * RATE; // quote units per lot
    assert.ok(quote * TPL * 10n ** 18n >= clearing * poolToken);
    assert.ok(quote * TPL * 10n ** 18n - clearing * poolToken < clearing);

    const token = await viem.getContractAt('LaunchToken', await l.launcher.read.token());
    let redeemed = 0n;
    for (const [id, w] of [ada!, ben!, cleo!].entries()) {
      const amount = await voucherOf(l, BigInt(id), w!);
      if (amount === 0n) continue;
      await l.launcher.write.redeem([amount], { account: w!.account });
      assert.equal(await token.read.balanceOf([w!.account.address]), amount);
      redeemed += amount;
    }
    assert.ok(redeemed > 0n);
  });

  void it('refunds in the quote token when the launch never goes through', async () => {
    const l = await soldOut();
    await unwrapProceeds(l);
    const quote = await l.launcher.read.proceeds();
    await portal.write.setRejecting([true]);
    await assert.rejects(l.launcher.write.launch([salt]), /rejected/);
    assert.equal(await quoteAsset.read.balanceOf([l.launcher.address]), quote);
    await portal.write.setRejecting([false]);
    await l.launcher.write.abort({ account: ctx.guardian.account });
    const supply = await l.launcher.read.refundSupply();
    const amount = await voucherOf(l, 0n, ada!);
    const before = await quoteAsset.read.balanceOf([ada!.account.address]);
    await l.launcher.write.redeem([amount], { account: ada!.account });
    assert.equal((await quoteAsset.read.balanceOf([ada!.account.address])) - before, (amount * quote) / supply);
  });

  void it('never takes native BNB', async () => {
    const l = await open();
    await assert.rejects(dov!.sendTransaction({ to: l.launcher.address, value: 1n }), /UnexpectedNative/);
    await networkHelpers.impersonateAccount(quoteAsset.address);
    await networkHelpers.setBalance(quoteAsset.address, e('1'));
    const asset = await viem.getWalletClient(quoteAsset.address);
    await assert.rejects(asset.sendTransaction({ to: l.launcher.address, value: 1n }), /UnexpectedNative/);
  });

  void it('creates a Launcher only while the Portal accepts the quote token', async () => {
    const { factory, form, encode, creator } = ctx;
    const data = encode(await form());
    const create = () => portal.write.newLauncher([factory.address, data], { account: creator.account });
    await portal.write.setQuote([quoteAsset.address, false, false]);
    await assert.rejects(create(), /QuoteNotEnabled/);
    await portal.write.setQuote([quoteAsset.address, true, true]);
    await assert.rejects(create(), /QuoteNotEnabled/);
    await portal.write.setQuote([quoteAsset.address, true, false]);
    await create();
    const schema = await factory.read.launcherDataSchema();
    assert.deepEqual(schema.fields.map((f) => f.name), FORM[0].components.map((c) => c.name));
    assert.ok(!JSON.stringify(schema).includes('BNB'));
  });

  void it('keeps a WBNB-only factory from being built over another token', async () => {
    await assert.rejects(
      viem.deployContract('SottoLauncherFactory', [ctx.sottoFactory.address, ctx.native.address]),
      /PayTokenNotWrappedNative/,
    );
  });

  void it('refuses a quote token that does not have 18 decimals, which the form could not state', async () => {
    const usdc = await viem.deployContract('MockUSDC');
    await ctx.wrappers.write.getOrCreate([usdc.address]);
    const sottoFactory = await viem.deployContract('SottoFactory', [
      await ctx.wrappers.read.wrapperOf([usdc.address]), ctx.wrappers.address,
    ]);
    await assert.rejects(
      viem.deployContract('SottoQuoteLauncherFactory', [sottoFactory.address, ctx.native.address]),
      /QuoteNot18Decimals/,
    );
  });
});
