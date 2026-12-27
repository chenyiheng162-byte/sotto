// Shared plumbing for the scripts. CHAIN=local targets `npm run chain`; the default is BSC testnet.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createTestClient, createWalletClient, http, parseAbi } from 'viem';
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet as viemBscTestnet, hardhat as viemHardhat } from 'viem/chains';

import { loadWallets } from './wallets.mjs';

export const isLocal = process.env.CHAIN === 'local';
export const chain = isLocal ? viemHardhat : viemBscTestnet;
export const RPC = isLocal ? 'http://127.0.0.1:8545' : (process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet.publicnode.com');
// Run by Zama on BSC testnet, from the protocol registry.
export const USDC = '0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC';
export const CUSDC = '0xbD875FBC6048461f703691793049Da082CeF9e78';

export const publicClient = createPublicClient({ chain, transport: http(RPC, { timeout: 120_000 }), pollingInterval: isLocal ? 50 : 1500 });
export const testClient = isLocal ? createTestClient({ chain, mode: 'hardhat', transport: http(RPC, { timeout: 120_000 }) }) : undefined;
export function walletFor(account) {
  const client = createWalletClient({ account, chain, transport: http(RPC, { timeout: 120_000 }) });
  // The FHE SDK asks for signatures by address only, which viem would forward to the RPC node.
  client.signTypedData = (data) => account.signTypedData(data);
  return client;
}

/** Local accounts are Hardhat's public test accounts; testnet ones come from .secrets/. */
export function accounts() {
  if (!isLocal) return loadWallets();
  const mnemonic = 'test test test test test test test test test test test junk';
  const roles = ['deployer', 'ada', 'ben', 'cleo', 'dov'];
  return Object.fromEntries(roles.map((r, i) => [r, mnemonicToAccount(mnemonic, { addressIndex: i })]));
}
export const freshAccount = () => privateKeyToAccount(generatePrivateKey());

/** The same FHE layer the web app uses, with the Node.js relayer transport on public networks. */
export async function makeFhe(account) {
  const wallet = walletFor(account);
  if (isLocal) {
    const { createLocalFhe } = await import('../web/src/lib/fhe-local.ts');
    return createLocalFhe(publicClient, wallet);
  }
  const { createZamaFhe } = await import('../web/src/lib/fhe-zama.ts');
  const { MemoryStorage } = await import('../web/node_modules/@zama-fhe/sdk/dist/esm/index.js');
  const { node } = await import('../web/node_modules/@zama-fhe/sdk/dist/esm/node/index.js');
  return createZamaFhe({ rpc: RPC, backups: [], reads: { request: publicClient.request }, publicClient, wallet, storage: new MemoryStorage(), relayer: node() });
}

export function artifact(file, contract = file) {
  return JSON.parse(readFileSync(new URL(`../artifacts/contracts/${file}.sol/${contract}.json`, import.meta.url)));
}

const deploymentsFile = new URL('../web/src/deployments.json', import.meta.url);
export function deployments() {
  return existsSync(deploymentsFile) ? JSON.parse(readFileSync(deploymentsFile, 'utf8')) : {};
}
export function saveDeployment(value) {
  const all = deployments();
  // Keeps what other scripts recorded for this chain, such as the Flap addresses.
  writeFileSync(deploymentsFile, `${JSON.stringify({ ...all, [chain.id]: { ...all[chain.id], ...value } }, null, 2)}\n`);
}

export const erc20Abi = parseAbi([
  'function mint(address,uint256)',
  'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);

/** Estimate, send, wait, and throw if the transaction reverted. */
export async function send(account, request) {
  const wallet = walletFor(account);
  const gas = await publicClient.estimateContractGas({ account, ...request });
  const hash = await wallet.writeContract({ ...request, gas: (gas * 12n) / 10n });
  return settled(hash, request.functionName);
}
export async function deploy(account, art, args = []) {
  const hash = await walletFor(account).deployContract({ abi: art.abi, bytecode: art.bytecode, args });
  return settled(hash, 'deploy');
}
async function settled(hash, label) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
  return receipt;
}
export const link = (hash) => (isLocal ? hash : `https://testnet.bscscan.com/tx/${hash}`);
