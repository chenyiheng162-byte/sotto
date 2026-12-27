import { formatUnits, parseUnits } from 'viem';

import { isNodeFailure } from './page.js';

export const USDC_DECIMALS = 6;
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

export const usd = (v: bigint) =>
  Number(formatUnits(v, USDC_DECIMALS)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
/** Wrapper units (6 decimals) as whole tokens. */
export const tokens = (v: bigint) => plain.format(Number(formatUnits(v, 6)));
export const tokensCompact = (v: bigint) => compact.format(Number(formatUnits(v, 6)));
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function parseUsd(text: string): bigint | undefined {
  const typed = text.replace(/ /g, '');
  // "1,500" is fifteen hundred. "1,5" or "0,005" may be a decimal comma, so they are refused instead of being guessed.
  if (typed.includes(',') && !/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(typed)) return undefined;
  const clean = typed.replace(/,/g, '');
  if (!/^\d+(\.\d{1,6})?$/.test(clean)) return undefined;
  return parseUnits(clean, USDC_DECIMALS);
}

export function duration(seconds: number): string {
  if (seconds <= 0) return '0s';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function errorText(error: unknown): string {
  const e = error as { shortMessage?: string; message?: string; code?: number; cause?: { code?: number } };
  if (e.code === 4001 || e.cause?.code === 4001) return 'You declined the request in your wallet. Nothing was sent.';
  const text = e.shortMessage ?? e.message ?? String(error);
  if (/insufficient funds|exceeds the balance/i.test(text)) {
    return 'This wallet has no tBNB for gas. Get some from a BSC testnet faucet (docs.bnbchain.org lists them), then try again.';
  }
  // Sent but not yet seen in a block. Saying "try again" here would make people pay for it twice.
  const sent = /waiting for transaction with hash "(0x[0-9a-fA-F]+)"/.exec(text);
  if (sent) {
    return `Your transaction was sent but is not confirmed yet. Look it up on testnet.bscscan.com before pressing the button again: ${sent[1]}`;
  }
  if (/unknown error occurred while executing the contract function/i.test(text) && isNodeFailure(error)) {
    return 'The chain did not respond. Check your connection and try again.';
  }
  if (/HTTP request failed|request took too long/i.test(text)) {
    return 'Could not reach the BSC testnet node. Check your connection, wait a moment, and try again.';
  }
  if (/failed to fetch|fetch failed|networkerror|load failed|timed out/i.test(text)) {
    return 'A network request failed (the BSC testnet node or Zama’s testnet). Check your connection, wait a moment, and try again.';
  }
  return text.split('\n')[0]!.slice(0, 280);
}
