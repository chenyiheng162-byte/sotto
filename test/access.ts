import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { zeroHash } from 'viem';

import { reach, readable, type Reader } from '../web/src/lib/access.js';
import { setup, USDC } from './helpers.js';

// The address of Zama's access contract in the local FHEVM stack, as in web/src/lib/chain.ts.
const acl = '0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D';

void describe('Who can read a bid', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let client: Reader;
  before(async () => {
    ctx = await setup();
    client = ctx.publicClient as unknown as Reader;
  });

  void it('follows the grants: bidder only, then the auditor, for that one bid', async () => {
    const [issuer, alice, bob, auditor] = ctx.wallets;
    const { sale } = await ctx.launch({ lots: 100n, tokensPerLot: 1000n, minRaise: 0n, ladder: [USDC(1), USDC(2)] });
    for (const w of [alice!, bob!]) {
      await ctx.fund(w, USDC(50), sale.address);
      await ctx.bid(sale, w, 1, USDC(50));
    }
    const all = async (id: bigint) => {
      const b = await sale.read.getBid([id]);
      const who = [alice!, bob!, issuer!, auditor!].map((w) => w.account.address);
      return Promise.all([...who, 'public' as const].map((w) => reach(client, acl, b, w)));
    };
    assert.deepEqual(await all(0n), ['all', 'none', 'none', 'none', 'none']);
    await sale.write.grantView([0n, auditor!.account.address], { account: alice!.account });
    assert.deepEqual(await all(0n), ['all', 'none', 'none', 'all', 'none']);
    assert.deepEqual(await all(1n), ['none', 'all', 'none', 'none', 'none']);

    const bid = await sale.read.getBid([0n]);
    assert.equal(bid.spend, zeroHash);
    assert.deepEqual(await readable(client, acl, bid, auditor!.account.address), { ...bid });
    assert.equal(await readable(client, acl, bid, bob!.account.address), undefined);
  });
});

void describe('A bid shared before it was claimed', () => {
  const h = (n: number) => `0x${String(n).padStart(64, '0')}` as const;
  const bid = { rung: h(1), budget: h(2), spend: h(3), tokens: h(4) };
  const only = (...open: string[]): Reader => ({ readContract: ({ args }) => Promise.resolve(open.includes(args[0] as string)) });

  void it('is readable in part, with the rest blanked out', async () => {
    assert.equal(await reach(only(h(1), h(2)), acl, bid, acl), 'some');
    assert.deepEqual(await readable(only(h(1), h(2)), acl, bid, acl), { ...bid, spend: zeroHash, tokens: zeroHash });
  });

  void it('gives no answer when the chain gives none', async () => {
    const down: Reader = { readContract: () => Promise.reject(new Error('down')) };
    await assert.rejects(reach(down, acl, bid, acl), /down/);
    await assert.rejects(readable(down, acl, bid, acl), /down/);
    const empty = { rung: zeroHash, budget: zeroHash, spend: zeroHash, tokens: zeroHash };
    await assert.rejects(reach(only(), acl, empty, acl), /no stored values/);
  });
});
