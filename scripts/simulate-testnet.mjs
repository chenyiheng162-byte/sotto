// Dry-runs deploy -> mint -> shield -> open sale -> sealed bid against live BSC-testnet state with
// eth_simulateV1. Needs no tBNB. The bid is encrypted by the real Zama testnet relayer, so this
// checks the proof, ACL and HCU limits of the deployed protocol, not a mock.
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeDeployData, encodeFunctionData, getContractAddress, http, parseAbi, parseEther } from 'viem';
import { bscTestnet as viemBscTestnet } from 'viem/chains';

import { loadWallets } from './wallets.mjs';
import { CUSDC, RPC, USDC, makeFhe } from './lib.mjs';

const art = (f, c = f) => JSON.parse(readFileSync(new URL(`../artifacts/contracts/${f}.sol/${c}.json`, import.meta.url)));
const { deployer } = loadWallets();
const client = createPublicClient({ chain: viemBscTestnet, transport: http(RPC) });

const factoryArt = art('SottoFactory');
const saleArt = art('SottoSale');
const wrappersArt = art('ConfidentialWrapper', 'ConfidentialWrapperFactory');
const nonce = await client.getTransactionCount({ address: deployer.address });
const wrappers = getContractAddress({ from: deployer.address, nonce: BigInt(nonce) });
const factory = getContractAddress({ from: deployer.address, nonce: BigInt(nonce + 1) });
// The factory's nonces: 1 = sale implementation, 2 = launch token, 3 = first sale clone.
const sale = getContractAddress({ from: factory, nonce: 3n });

const erc20 = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256)']);
const c7984 = parseAbi(['function wrap(address,uint256)', 'function setOperator(address,uint48)']);
const { timestamp } = await client.getBlock();

console.log('encrypting with the live relayer for', sale);
const fhe = await makeFhe(deployer);
const t0 = Date.now();
const enc = await fhe.encryptBid(sale, deployer.address, 5, 250_000_000n);
console.log(`encrypted + proof attested in ${Date.now() - t0} ms`);

const call = (to, abi, functionName, args) => ({ to, data: encodeFunctionData({ abi, functionName, args }) });
const ladder = Array.from({ length: 8 }, (_, i) => BigInt(i + 1) * 500_000n);
const steps = [
  ['deploy wrappers', { data: encodeDeployData({ abi: wrappersArt.abi, bytecode: wrappersArt.bytecode }) }],
  ['deploy factory', { data: encodeDeployData({ abi: factoryArt.abi, bytecode: factoryArt.bytecode, args: [CUSDC, wrappers] }) }],
  ['mint USDC', call(USDC, erc20, 'mint', [deployer.address, 1000_000_000n])],
  ['approve', call(USDC, erc20, 'approve', [CUSDC, 1000_000_000n])],
  ['shield', call(CUSDC, c7984, 'wrap', [deployer.address, 1000_000_000n])],
  ['launch sale', call(factory, factoryArt.abi, 'launch', ['Murmur', 'MURMUR', 1_000_000_000n, {
    lots: 200n, tokensPerLot: 1_000_000n, minRaise: 0n, opensAt: 0, closesAt: Number(timestamp) + 3600, ladder, metadata: '',
  }])],
  ['set operator', call(CUSDC, c7984, 'setOperator', [sale, 2 ** 40])],
  ['sealed bid', call(sale, saleArt.abi, 'bid', [enc.rung, enc.budget, enc.proof])],
];
const { results } = await client.simulateCalls({
  account: deployer.address,
  calls: steps.map(([, c]) => c),
  stateOverrides: [{ address: deployer.address, balance: parseEther('10') }],
});
let gas = 0n;
results.forEach((r, i) => {
  gas += r.gasUsed;
  console.log(steps[i][0].padEnd(16), r.status, String(r.gasUsed).padStart(9), r.error ? (r.error.shortMessage ?? r.error.message) : '');
});
console.log('total gas', gas, '≈', Number(gas) * 0.1e-9, 'tBNB at 0.1 gwei');
fhe.dispose();
process.exit(results.every((r) => r.status === 'success') ? 0 : 1);
