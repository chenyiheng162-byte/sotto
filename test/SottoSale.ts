import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Hex } from 'viem';

import { USDC, setup } from './helpers.js';
import { clear, type ModelBid } from './model.js';

const LADDER = [USDC(1), USDC(2), USDC(3), USDC(4)]; // price per lot
const base = { lots: 100n, tokensPerLot: 1000n, minRaise: 0n, ladder: LADDER };
const LOT_UNITS = 1000n * 10n ** 6n;

type Ctx = Awaited<ReturnType<typeof setup>>;

/** Runs a whole sale on chain and checks every payout against the reference model. */
async function runAndCompare(ctx: Ctx, bids: ModelBid[], terms = base) {
  const { launch, wallets, fund, bid, settle, balance, cusdc, issuer, token } = { ...ctx, token: undefined };
  void token;
  const { sale, ctoken, token: erc20 } = await launch(terms);
  const bidders = bids.map((_, i) => wallets[1 + (i % (wallets.length - 1))]!);
  for (const [i, b] of bids.entries()) {
    await fund(bidders[i]!, b.budget, sale.address);
    await bid(sale, bidders[i]!, b.rung, b.budget);
  }
  const before = new Map<string, bigint>();
  for (const w of new Set(bidders)) before.set(w.account.address, await balance(cusdc, w.account.address));
  const issuerBefore = await balance(cusdc, issuer.account.address);
  const erc20Before = await erc20.read.balanceOf([issuer.account.address]);

  await settle(sale);
  const want = clear(terms.ladder, terms.lots, LOT_UNITS, terms.minRaise, bids);
  assert.equal(await sale.read.phase(), want.settled ? 2 : 3);
  if (want.settled) {
    const c = await sale.read.certificate();
    assert.deepEqual(
      [c.rung, c.price, c.demandAt, c.demandAbove, c.raised],
      [want.rung, want.price, want.demandAt, want.demandAbove, want.raised],
    );
  }

  for (let i = 0; i < bids.length; i++) await sale.write.claim([BigInt(i)], { account: wallets[19]!.account });

  const wantRefund = new Map<string, bigint>();
  const wantTokens = new Map<string, bigint>();
  want.fills.forEach((f, i) => {
    const a = bidders[i]!.account.address;
    wantRefund.set(a, (wantRefund.get(a) ?? 0n) + f.refund);
    wantTokens.set(a, (wantTokens.get(a) ?? 0n) + f.tokens);
  });
  for (const [a, refund] of wantRefund) {
    assert.equal((await balance(cusdc, a as Hex)) - before.get(a)!, refund, `refund of ${a}`);
    assert.equal(await balance(ctoken, a as Hex), wantTokens.get(a), `tokens of ${a}`);
  }

  // Conservation: after the dust sweep nothing is left, and the issuer gets exactly what was spent.
  if (want.settled) {
    await sale.write.sweepDust();
    const spent = want.fills.reduce((s, f) => s + f.spend, 0n);
    assert.equal((await balance(cusdc, issuer.account.address)) - issuerBefore, spent);
    assert.ok(want.raised - spent <= BigInt(bids.length) && spent <= want.raised);
  }
  if (!want.settled) await sale.write.reclaimSupply();
  assert.equal(await balance(cusdc, sale.address), 0n);
  assert.equal(await balance(ctoken, sale.address), 0n);
  assert.equal(await erc20.read.balanceOf([sale.address]), 0n);

  // Every token on sale ends up with a bidder or back with the issuer.
  const supply = terms.lots * terms.tokensPerLot * 10n ** 18n;
  const toBidders = want.fills.reduce((s, f) => s + f.tokens, 0n) * 10n ** 12n;
  const dust = (await balance(ctoken, issuer.account.address)) * 10n ** 12n;
  const returned = (await erc20.read.balanceOf([issuer.account.address])) - erc20Before;
  assert.equal(toBidders + dust + returned, supply);
  return { sale, want };
}

void describe('SottoSale: pricing and allocation', async () => {
  const ctx = await setup();
  const b = (rung: number, usdc: number): ModelBid => ({ rung, budget: USDC(usdc) });

  void it('clears at the highest price that sells everything, marginal rung pro rata', async () => {
    const { want } = await runAndCompare(ctx, [b(3, 150), b(2, 100), b(2, 150), b(1, 500), b(0, 90)]);
    assert.equal(want.rung, 2);
    assert.equal(want.fills[0]!.refund, 0n);
    assert.equal(want.fills[3]!.refund, USDC(500));
  });

  void it('rations bids above the clearing rung when they alone oversubscribe it', async () => {
    // 350 at rung 3 covers 300 (price 3) but not 400 (price 4); rung-2 bids must get nothing.
    const { want } = await runAndCompare(ctx, [b(3, 200), b(3, 150), b(2, 70)]);
    assert.equal(want.rung, 2);
    assert.ok(want.demandAbove > want.raised);
    assert.equal(want.fills[2]!.spend, 0n);
  });

  void it('splits a full tie evenly', async () => {
    const { want } = await runAndCompare(ctx, [b(1, 200), b(1, 200), b(1, 200)]);
    assert.equal(want.fills[0]!.spend, want.fills[2]!.spend);
  });

  void it('sells everything at the top rung when demand is far over', async () => {
    const { want } = await runAndCompare(ctx, [b(3, 5000), b(3, 12345.678901), b(0, 1)]);
    assert.equal(want.rung, 3);
  });

  void it('fills everyone at the reserve price when undersubscribed and returns unsold tokens', async () => {
    const { want } = await runAndCompare(ctx, [b(3, 20), b(0, 33.333333)]);
    assert.equal(want.raised, USDC(53.333333));
  });

  void it('settles with no division when demand matches the supply exactly', async () => {
    await runAndCompare(ctx, [b(2, 100), b(1, 100)]);
  });

  void it('accepts zero budgets and several bids from one wallet', async () => {
    await runAndCompare(ctx, [b(3, 0), b(2, 310), b(3, 0)]);
  });

  void it('refunds everyone when the minimum raise is missed', async () => {
    const { want } = await runAndCompare(ctx, [b(3, 50), b(1, 20)], { ...base, minRaise: USDC(100) });
    assert.equal(want.settled, false);
  });

  void it('voids a sale whose only bids are worth zero', async () => {
    const { want } = await runAndCompare(ctx, [b(3, 0)]);
    assert.equal(want.settled, false);
  });

  void it('clamps a rung past the ladder to the top rung', async () => {
    await runAndCompare(ctx, [{ rung: 255, budget: USDC(900) }, b(3, 900)]);
  });

  void it('matches the reference model on randomised sales', async () => {
    let seed = 20261218;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    for (let round = 0; round < 25; round++) {
      const bids = Array.from({ length: 1 + rnd(8) }, () => ({
        rung: rnd(5),
        budget: BigInt(rnd(10) === 0 ? 0 : rnd(250_000_000) + 1),
      }));
      await runAndCompare(ctx, bids, { ...base, minRaise: rnd(3) === 0 ? USDC(120) : 0n });
    }
  });
});

void describe('SottoSale: attacks and lifecycle', async () => {
  const ctx = await setup();
  const { viem, launch, wallets, fund, bid, seal, settle, skipToClose, openCertificate, networkHelpers } = ctx;
  const [, alice, bob, carol] = wallets as [(typeof wallets)[0], (typeof wallets)[0], (typeof wallets)[0], (typeof wallets)[0]];

  void it('records an unfunded bid as zero, so it cannot move the price', async () => {
    const { sale, ctoken } = await launch(base);
    await fund(alice, USDC(100), sale.address);
    await bid(sale, alice, 0, USDC(100));
    await ctx.cusdc.write.setOperator([sale.address, 2 ** 40], { account: carol.account });
    await bid(sale, carol, 3, USDC(1_000_000)); // carol holds nothing
    await settle(sale);
    assert.equal((await sale.read.certificate()).demandAt, USDC(100));
    await sale.write.claim([1n]);
    assert.equal(await ctx.balance(ctoken, carol.account.address), 0n);
  });

  void it('rejects bids outside the window and before opening', async () => {
    const { sale } = await launch({ ...base, opensIn: 600 });
    await fund(alice, USDC(10), sale.address);
    const args = await seal(sale, alice, 1, USDC(5));
    await viem.assertions.revertWithCustomError(sale.write.bid(args, { account: alice.account }), sale, 'NotOpen');
    await skipToClose(sale);
    await viem.assertions.revertWithCustomError(sale.write.bid(args, { account: alice.account }), sale, 'NotOpen');
  });

  void it('rejects early close, early finalize and early claim', async () => {
    const { sale } = await launch(base);
    await fund(alice, USDC(500), sale.address);
    await bid(sale, alice, 1, USDC(500));
    await viem.assertions.revertWithCustomError(sale.write.close(), sale, 'NotClosed');
    await viem.assertions.revertWithCustomError(sale.write.finalize([0, 0n, 0n, '0x']), sale, 'WrongPhase');
    await viem.assertions.revertWithCustomError(sale.write.claim([0n]), sale, 'WrongPhase');
  });

  void it('rejects double claim, double close and double finalize', async () => {
    const { sale } = await launch(base);
    await fund(alice, USDC(500), sale.address);
    await bid(sale, alice, 1, USDC(500));
    await skipToClose(sale);
    await sale.write.close();
    await viem.assertions.revertWithCustomError(sale.write.close(), sale, 'WrongPhase');
    const c = await openCertificate(sale);
    await sale.write.finalize([c.rung, c.at, c.above, c.proof]);
    await viem.assertions.revertWithCustomError(
      sale.write.finalize([c.rung, c.at, c.above, c.proof]), sale, 'WrongPhase');
    await viem.assertions.revertWithCustomError(sale.write.sweepDust(), sale, 'ClaimsPending');
    await sale.write.claim([0n]);
    await viem.assertions.revertWithCustomError(sale.write.claim([0n]), sale, 'AlreadyClaimed');
  });

  void it('rejects a forged certificate and a proof from another sale', async () => {
    const mk = async (usdc: number) => {
      const { sale } = await launch(base);
      await fund(alice, USDC(usdc), sale.address);
      await bid(sale, alice, 1, USDC(usdc));
      await skipToClose(sale);
      await sale.write.close();
      return { sale, c: await openCertificate(sale) };
    };
    const one = await mk(500);
    const two = await mk(501);
    await assert.rejects(one.sale.write.finalize([0, one.c.at, one.c.above, one.c.proof]));
    await assert.rejects(one.sale.write.finalize([one.c.rung, one.c.at + 1n, one.c.above, one.c.proof]));
    await assert.rejects(one.sale.write.finalize([two.c.rung, two.c.at, two.c.above, two.c.proof]));
    await one.sale.write.finalize([one.c.rung, one.c.at, one.c.above, one.c.proof]);
  });

  void it('rejects an input proof made for another bidder', async () => {
    const { sale } = await launch(base);
    await fund(bob, USDC(50), sale.address);
    const args = await seal(sale, alice, 1, USDC(50));
    await assert.rejects(sale.write.bid(args, { account: bob.account }));
  });

  void it('lets only the bidder decrypt a bid, until they grant a viewer', async () => {
    const { sale } = await launch(base);
    await fund(alice, USDC(42), sale.address);
    await bid(sale, alice, 2, USDC(42));
    const { budget } = await sale.read.getBid([0n]);
    const read = (who: typeof alice) =>
      ctx.fhevm.helpers.decryptUint64({
        euint64: budget as Hex, contractAddress: sale.address, userAddress: who.account.address,
      });
    assert.equal(await read(alice), USDC(42));
    await assert.rejects(read(bob));
    await assert.rejects(read(ctx.issuer));
    await viem.assertions.revertWithCustomError(
      sale.write.grantView([0n, bob.account.address], { account: bob.account }), sale, 'NotBidder');
    await sale.write.grantView([0n, bob.account.address], { account: alice.account });
    assert.equal(await read(bob), USDC(42));
  });

  void it('keeps the rest of the demand curve sealed after settlement', async () => {
    const { sale } = await launch(base);
    await fund(alice, USDC(900), sale.address);
    await bid(sale, alice, 1, USDC(300));
    await bid(sale, alice, 3, USDC(50));
    await settle(sale);
    for (const handle of await sale.read.demandHandles()) {
      await assert.rejects(ctx.fhevm.helpers.decryptPublicUint64({ euint64: handle as Hex }));
      await assert.rejects(
        ctx.fhevm.helpers.decryptUint64({
          euint64: handle as Hex, contractAddress: sale.address, userAddress: ctx.issuer.account.address,
        }),
      );
    }
  });

  void it('pays a claim triggered by a stranger to the bidder', async () => {
    const { sale, ctoken } = await launch(base);
    await fund(bob, USDC(100), sale.address);
    await bid(sale, bob, 0, USDC(100));
    await settle(sale);
    await sale.write.claim([0n], { account: carol.account });
    assert.equal(await ctx.balance(ctoken, bob.account.address), 100n * LOT_UNITS);
  });

  void it('closes straight to a void when nobody bid', async () => {
    const { sale, token } = await launch(base);
    await skipToClose(sale);
    await sale.write.close();
    assert.equal(await sale.read.phase(), 3);
    await sale.write.reclaimSupply();
    assert.equal(await token.read.balanceOf([sale.address]), 0n);
  });

  void it('still refunds everyone when the token on sale refuses to move', async () => {
    const token = await viem.deployContract('FreezableToken');
    await token.write.approve([ctx.factory.address, 10n ** 23n]);
    await ctx.factory.write.sellExisting([
      token.address,
      { lots: 100n, tokensPerLot: 1000n, minRaise: 0n, opensAt: 0, closesAt: (await ctx.now()) + 3600, ladder: LADDER, metadata: '' },
    ]);
    const [addr] = await ctx.factory.read.latestSales([0n, 1n]);
    const sale = await viem.getContractAt('SottoSale', addr!);
    await fund(bob, USDC(400), sale.address);
    const before = await ctx.balance(ctx.cusdc, bob.account.address);
    await bid(sale, bob, 1, USDC(400));
    await skipToClose(sale);
    await sale.write.close();
    await token.write.setFrozen([true]);
    const c = await openCertificate(sale);
    await assert.rejects(sale.write.finalize([c.rung, c.at, c.above, c.proof]));
    await networkHelpers.time.increase(7 * 24 * 3600);
    await sale.write.voidStale();
    await sale.write.claim([0n]);
    assert.equal(await ctx.balance(ctx.cusdc, bob.account.address), before);
  });

  void it('lets anyone void a sale stuck in clearing after the grace period, with full refunds', async () => {
    const { sale } = await launch(base);
    await fund(bob, USDC(77), sale.address);
    const before = await ctx.balance(ctx.cusdc, bob.account.address);
    await bid(sale, bob, 0, USDC(77));
    await skipToClose(sale);
    await sale.write.close();
    await viem.assertions.revertWithCustomError(sale.write.voidStale(), sale, 'TooEarly');
    await networkHelpers.time.increase(7 * 24 * 3600);
    await sale.write.voidStale({ account: carol.account });
    await sale.write.claim([0n]);
    assert.equal(await ctx.balance(ctx.cusdc, bob.account.address), before);
  });

  void it('cannot void a sale that already settled, however late', async () => {
    const { sale } = await launch(base);
    await fund(bob, USDC(100), sale.address);
    await bid(sale, bob, 0, USDC(100));
    await ctx.settle(sale);
    await networkHelpers.time.increase(7 * 24 * 3600);
    await viem.assertions.revertWithCustomError(sale.write.voidStale(), sale, 'WrongPhase');
  });

  void it('keeps the supply where it is unless the sale has failed', async () => {
    const { sale, token } = await launch(base);
    const held = await token.read.balanceOf([sale.address]);
    await fund(bob, USDC(100), sale.address);
    await bid(sale, bob, 0, USDC(100));
    const refused = () => viem.assertions.revertWithCustomError(sale.write.reclaimSupply(), sale, 'WrongPhase');
    await refused(); // bidding
    await skipToClose(sale);
    await sale.write.close();
    await refused(); // clearing
    assert.equal(await token.read.balanceOf([sale.address]), held);
    const c = await openCertificate(sale);
    await sale.write.finalize([c.rung, c.at, c.above, c.proof]);
    await refused(); // settled
  });

  void it('voids a sale nobody closed, after the grace period, with full refunds', async () => {
    const { sale } = await launch(base);
    await fund(bob, USDC(55), sale.address);
    const before = await ctx.balance(ctx.cusdc, bob.account.address);
    await bid(sale, bob, 0, USDC(55));
    await skipToClose(sale);
    await viem.assertions.revertWithCustomError(sale.write.voidStale(), sale, 'TooEarly');
    await networkHelpers.time.increase(7 * 24 * 3600);
    await sale.write.voidStale({ account: carol.account });
    await sale.write.claim([0n]);
    assert.equal(await ctx.balance(ctx.cusdc, bob.account.address), before);
  });

  void it('rejects bad terms', async () => {
    const bad = [
      { ladder: [USDC(1)] },
      { ladder: [USDC(2), USDC(2)] },
      { ladder: [USDC(2), USDC(1)] },
      { ladder: [0n, USDC(1)] },
      { ladder: Array.from({ length: 17 }, (_, i) => USDC(i + 1)) },
      { lots: 0n },
      { tokensPerLot: 0n },
      { minRaise: USDC(401) },
      { duration: -10 },
    ];
    for (const t of bad) await assert.rejects(launch({ ...base, ...t }), JSON.stringify(t, (_, v) => String(v)));
  });

  void it('rejects terms whose raise or supply overflow the confidential 64-bit amounts', async () => {
    const { sale } = await launch(base);
    const huge = { totalSupply: 10n ** 15n };
    for (const t of [
      { ladder: [1n, 2n ** 63n] },
      { tokensPerLot: 2n ** 41n },
    ]) {
      await viem.assertions.revertWithCustomError(launch({ ...base, ...huge, ...t }), sale, 'InvalidConfig');
    }
  });

  void it('refuses to open a sale that was not sent the supply it offers', async () => {
    const { sale } = await launch(base);
    const helper = await viem.deployContract('CloneHelper');
    await helper.write.clone([await ctx.factory.read.saleImplementation()]);
    const empty = await viem.getContractAt('SottoSale', await helper.read.last());
    await viem.assertions.revertWithCustomError(
      empty.write.initialize([await sale.read.config(), LADDER]), empty, 'InvalidConfig');
  });

  void it('takes no bid once the sale has left bidding', async () => {
    const { sale } = await launch(base);
    await fund(bob, USDC(10), sale.address);
    const sealed = await ctx.seal(sale, bob, 0, USDC(10));
    await skipToClose(sale);
    await sale.write.close();
    await viem.assertions.revertWithCustomError(sale.write.bid(sealed, { account: bob.account }), sale, 'WrongPhase');
  });

  void it('sweeps nothing to the issuer from a sale that has not settled', async () => {
    const { sale } = await launch(base);
    await viem.assertions.revertWithCustomError(sale.write.sweepDust(), sale, 'WrongPhase');
  });

  void it('cannot initialise the implementation or re-initialise a sale', async () => {
    const { sale } = await launch(base);
    const cfg = await sale.read.config();
    const impl = await viem.getContractAt('SottoSale', await ctx.factory.read.saleImplementation());
    for (const s of [sale, impl]) {
      await viem.assertions.revertWithCustomError(s.write.initialize([cfg, LADDER]), s, 'InvalidInitialization');
    }
  });

  void it('sells an existing ERC-20 and lets a winner unwrap to it', async () => {
    const { factory, issuer, publicClient } = ctx;
    const token = await viem.deployContract('LaunchToken', ['Old', 'OLD', 10n ** 24n, issuer.account.address]);
    await token.write.approve([factory.address, 10n ** 23n]);
    const t = await ctx.now();
    await factory.write.sellExisting([
      token.address,
      { lots: 100n, tokensPerLot: 1000n, minRaise: 0n, opensAt: 0, closesAt: t + 3600, ladder: LADDER, metadata: '' },
    ]);
    const [addr] = await factory.read.latestSales([0n, 1n]);
    const sale = await viem.getContractAt('SottoSale', addr!);
    await fund(alice, USDC(100), sale.address);
    await bid(sale, alice, 0, USDC(100));
    await settle(sale);
    await sale.write.claim([0n]);

    const wrapper = await viem.getContractAt('ConfidentialWrapper', (await sale.read.config()).saleToken);
    const amount = 100n * LOT_UNITS;
    const enc = await ctx.fhevm.helpers.encryptUint64({
      value: amount, contractAddress: wrapper.address, userAddress: alice.account.address,
    });
    const me = alice.account.address;
    const hash = await wrapper.write.unwrap([me, me, enc.externalEuint64 as Hex, enc.inputProof as Hex], {
      account: alice.account,
    });
    const { blockNumber } = await publicClient.getTransactionReceipt({ hash });
    const [ev] = await publicClient.getContractEvents({
      address: wrapper.address, abi: wrapper.abi, eventName: 'UnwrapRequested', fromBlock: blockNumber,
    });
    const id = ev!.args.unwrapRequestId!;
    const out = await ctx.fhevm.helpers.decryptPublicUint64WithSignatures({ euint64: id });
    await wrapper.write.finalizeUnwrap([id, out.clearValue, out.checkSignaturesArgs.decryptionProof as Hex]);
    assert.equal(await token.read.balanceOf([me]), 100_000n * 10n ** 18n);
  });

  void it('stays inside the protocol limits with the longest ladder', async () => {
    const ladder = Array.from({ length: 16 }, (_, i) => USDC(i + 1));
    const { sale } = await launch({ ...base, ladder });
    await fund(alice, USDC(5000), sale.address);
    const report: Record<string, string> = {};
    const measure = async (name: string, hash: Hex) => {
      const r = await ctx.publicClient.getTransactionReceipt({ hash });
      const h = await ctx.fhevm.computeTransactionHCU(hash);
      report[name] = `gas ${r.gasUsed}, HCU ${h.globalHCU}, depth ${h.maxHCUDepth}`;
      assert.ok(h.globalHCU < 20_000_000 && h.maxHCUDepth < 5_000_000, name);
    };
    await measure('bid (first)', (await bid(sale, alice, 9, USDC(900))).transactionHash);
    await measure('bid', (await bid(sale, alice, 7, USDC(700))).transactionHash);
    await skipToClose(sale);
    await measure('close', await sale.write.close());
    const c = await openCertificate(sale);
    await measure('finalize', await sale.write.finalize([c.rung, c.at, c.above, c.proof]));
    await measure('claim', await sale.write.claim([0n]));
    console.table(report);
  });
});
