// A first-time visitor: the wallet knows only Ethereum mainnet, has no test BNB and no tokens, and may say no.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { afterSend, cannotPay, chainUnknown, onWalletEvent, putOnChain, safeStorage, type ChainSpec } from '../web/src/lib/browserwallet.js';
import { errorText, parseUsd } from '../web/src/lib/format.js';

const BSC: ChainSpec = {
  chainId: '0x61', chainName: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'tBNB', symbol: 'tBNB', decimals: 18 }, rpcUrls: ['https://example.invalid'], blockExplorerUrls: [],
};
const fail = (message: string, code?: number, extra: object = {}) => Object.assign(new Error(message), { code, ...extra });

/** A wallet with only Ethereum mainnet. `style` is how it says the chain is unknown. */
function emptyWallet(style: 'plain' | 'wrapped' | 'words' = 'plain', { addSwitches = true } = {}) {
  let chain = '0x1';
  const known = new Set(['0x1']);
  const calls: string[] = [];
  const request = async ({ method, params }: { method: string; params?: any[] }) => {
    calls.push(method);
    if (method === 'eth_chainId') return chain;
    if (method === 'wallet_switchEthereumChain') {
      if (!known.has(params![0].chainId)) {
        if (style === 'plain') throw fail('Unrecognized chain ID', 4902);
        if (style === 'wrapped') throw fail('Internal error', -32603, { data: { originalError: { code: 4902 } } });
        throw fail('Unrecognized chain ID "0x61". Try adding the chain using wallet_addEthereumChain first.', -32603);
      }
      chain = params![0].chainId;
      return null;
    }
    if (method === 'wallet_addEthereumChain') {
      known.add(params![0].chainId);
      if (addSwitches) chain = params![0].chainId;
      return null;
    }
    throw fail('unsupported ' + method, 4200);
  };
  return { provider: { request } as any, calls, chain: () => chain };
}

describe('a wallet that has never seen BSC testnet', () => {
  for (const style of ['plain', 'wrapped', 'words'] as const) {
    it(`is asked to add the chain when it says so ${style === 'plain' ? 'with code 4902' : style === 'wrapped' ? 'one level down' : 'only in words'}`, async () => {
      const w = emptyWallet(style);
      await putOnChain(w.provider, BSC);
      assert.equal(w.chain(), '0x61');
      assert.ok(w.calls.includes('wallet_addEthereumChain'));
    });
  }

  it('is switched again after the add, for wallets that only add', async () => {
    const w = emptyWallet('plain', { addSwitches: false });
    await putOnChain(w.provider, BSC);
    assert.equal(w.chain(), '0x61');
  });

  it('gets a plain message when it stays on another chain', async () => {
    const w = emptyWallet('plain', { addSwitches: false });
    const stuck = { request: (a: { method: string }) => (a.method === 'wallet_switchEthereumChain' ? Promise.resolve(null) : w.provider.request(a)) } as never;
    await assert.rejects(putOnChain(stuck, BSC), /still on another network/);
  });

  it('passes a refusal on instead of adding the chain', async () => {
    const provider = { request: async () => { throw fail('User rejected the request.', 4001); } } as never;
    await assert.rejects(putOnChain(provider, BSC), (e: { code: number }) => e.code === 4001);
    assert.match(errorText(fail('User rejected the request.', 4001)), /declined/);
  });

  it('does not take other errors for an unknown chain', () => {
    assert.equal(chainUnknown(fail('User rejected the request.', 4001)), false);
    assert.equal(chainUnknown(fail('already pending', -32002)), false);
  });
});

describe('what the wallet does after connecting', () => {
  it('keeps the visitor signed in when it repeats the chain it is on', () => {
    assert.equal(onWalletEvent('chainChanged', '0x61', 97), undefined);
    assert.equal(onWalletEvent('chainChanged', '0x061', 97), undefined);
  });
  it('ignores a repeat of the connected account', () => {
    assert.equal(onWalletEvent('accountsChanged', ['0xABC'], 97, '0xabc'), undefined);
  });
  it('signs out, with a reason, on another chain or another account', () => {
    assert.match(onWalletEvent('chainChanged', '0x1', 97)!, /another network/);
    assert.match(onWalletEvent('chainChanged', 'nonsense', 97)!, /another network/);
    assert.match(onWalletEvent('accountsChanged', ['0xabc'], 97)!, /account/);
    assert.match(onWalletEvent('accountsChanged', [], 97)!, /locked/);
  });
});

describe('a wallet with no test BNB and a node that is down', () => {
  it('tells the visitor to get test BNB, not a raw RPC error', () => {
    assert.match(errorText(fail('insufficient funds for gas * price + value: address 0x3b1f have 0 want 1')), /no tBNB/);
  });
  it('is stopped before the wallet is asked to sign', () => {
    assert.match(cannotPay(0n)!, /no tBNB/);
    assert.match(cannotPay(10n ** 15n, 5n * 10n ** 15n)!, /0\.005 tBNB plus gas/);
    assert.equal(cannotPay(1n), undefined);
  });
  it('never says "try again" about a transaction that was already sent', () => {
    const text = errorText(new Error('Timed out while waiting for transaction with hash "0xab12" to be confirmed.'));
    assert.match(text, /was sent.*before pressing.*0xab12/);
    assert.doesNotMatch(text, /Could not reach/);
  });
  it('keeps that warning when the node drops while waiting for the receipt', async () => {
    const lost = () => Promise.reject(Object.assign(new Error('HTTP request failed.'), { shortMessage: 'HTTP request failed.' }));
    const error = await afterSend('0xab12', lost).then(() => assert.fail('should throw'), (e: unknown) => e);
    assert.match(errorText(error), /was sent.*before pressing.*0xab12/);
    assert.doesNotMatch(errorText(error), /try again/);
  });
  it('covers a slow node, and does not blame the node for every fetch', () => {
    assert.match(errorText(new Error('The request took too long to respond.')), /node/);
    assert.match(errorText(new TypeError('Failed to fetch')), /Zama/);
  });
  it('recognises a failed node read inside a generic contract error', () => {
    const message = 'An unknown error occurred while executing the contract function "certificate".';
    const wrapped = new Error(message, { cause: new TypeError('Failed to fetch') });
    assert.match(errorText(wrapped), /connection/);
    assert.equal(errorText(new Error(message)), message);
  });
  it('says the node cannot be reached instead of "HTTP request failed."', () => {
    assert.match(errorText(new Error('HTTP request failed.\n\nURL: https://bsc-testnet.publicnode.com')), /Could not reach/);
  });
});

describe('a browser that blocks site data', () => {
  const blocked = () => { throw new DOMException('Access is denied for this document.', 'SecurityError'); };
  it('still keeps the test wallet key for the visit', () => {
    const s = safeStorage(blocked as never);
    assert.equal(s.get('k'), null);
    s.set('k', '0x1');
    assert.equal(s.get('k'), '0x1');
  });
  it('uses real storage when it works', () => {
    const data = new Map<string, string>();
    const s = safeStorage(() => ({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }) as never);
    s.set('k', 'v');
    assert.equal(data.get('k'), 'v');
  });
});

describe('a visitor who types a comma', () => {
  it('reads it as thousands or refuses it, never as ten times the amount', () => {
    assert.equal(parseUsd('1,500'), 1_500_000_000n);
    assert.equal(parseUsd('1,500.25'), 1_500_250_000n);
    for (const typed of ['1,5', '99,50', '0,005', '1,50,0']) assert.equal(parseUsd(typed), undefined, typed);
  });
});
