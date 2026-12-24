// Dry-runs a sealed Flap round against live BSC testnet state with eth_simulateV1: Flap's real Pool Launch Portal
// creates the Launcher, and three bids encrypted by the live Zama testnet are accepted by its sale. Then the
// clock moves past the deadline and the sale closes. Nothing is sent, and no key or tBNB is needed.
//
// It stops at `close`: the numbers a sale opens can only be decrypted once the sale is really on chain.
//
//   npm run flap:simulate
import { writeFileSync } from 'node:fs';
import {
  concatHex, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, getContractAddress, parseAbi, parseEther,
} from 'viem';

import { artifact, deployments, freshAccount, makeFhe, publicClient } from './lib.mjs';

const PORTAL = '0x000042108465206185A077Edc3F3fd2b49060000';
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
const RATE = 10n ** 12n; // wei per confidential WBNB base unit
const SHIELD = parseEther('0.0025');
const PLAN = [[3, parseEther('0.0015')], [1, parseEther('0.001')], [0, parseEther('0.002')]]; // [rung, budget]

const { wrappers } = deployments()[97];
const issuer = freshAccount(); // never signs a transaction; balances below exist only in the simulation
const bidders = PLAN.map(freshAccount);

const abi = {
  wrappers: artifact('ConfidentialWrapper', 'ConfidentialWrapperFactory').abi,
  launcher: artifact('flap/SottoLauncher', 'SottoLauncher').abi,
  sale: artifact('SottoSale').abi,
  portal: parseAbi(['function newLauncher(address factory, bytes data) returns (address launcher)']),
  wbnb: parseAbi(['function deposit() payable', 'function approve(address,uint256)']),
  cwbnb: parseAbi(['function wrap(address,uint256)', 'function setOperator(address,uint48)']),
};
const call = (label, from, to, a, functionName, args = [], value = 0n) =>
  ({ label, abi: a, functionName, call: { account: from.address, to, value, data: encodeFunctionData({ abi: a, functionName, args }) } });
const create = (label, art, types, args) =>
  ({ label, call: { account: issuer.address, data: concatHex([art.bytecode, encodeAbiParameters(types, args)]) } });
const ADDRESSES = [{ type: 'address' }, { type: 'address' }];

const block = await publicClient.getBlock();
const closesAt = block.timestamp + 3600n;
const stateOverrides = [issuer, ...bidders].map((a) => ({ address: a.address, balance: parseEther('1') }));

/** Runs the steps on top of the same block, the last ones after the deadline. Returns one result per step. */
async function simulate(steps, late = []) {
  const blocks = [{ blockOverrides: { time: block.timestamp + 60n }, stateOverrides, calls: steps.map((s) => s.call) }];
  if (late.length) blocks.push({ blockOverrides: { time: closesAt + 1n }, calls: late.map((s) => s.call) });
  const out = await publicClient.simulateBlocks({ blockNumber: block.number, blocks });
  return out.flatMap((b) => b.calls).map((r, i) => {
    const step = [...steps, ...late][i];
    if (r.status !== 'success') throw new Error(`${step.label} reverted: ${r.error?.shortMessage ?? r.data}`);
    return { ...step, gas: r.gasUsed, value: step.abi && r.data !== '0x' ? decodeFunctionResult({ ...step, data: r.data }) : undefined };
  });
}

// Each step needs addresses that the one before it creates. Addresses depend only on nonces, so they stay the same.
const [{ value: cwbnb }] = await simulate([call('confidential WBNB wrapper', issuer, wrappers, abi.wrappers, 'getOrCreate', [WBNB])]);
const sottoFactory = getContractAddress({ from: issuer.address, nonce: 1n });
const factory = getContractAddress({ from: issuer.address, nonce: 2n });
const form = encodeAbiParameters(
  [{ type: 'tuple', components: ['string', 'string', 'string', 'uint256', 'uint256', 'uint256', 'uint16', 'uint256', 'uint256'].map((type) => ({ type })) }],
  [['Murmur', 'MURMUR', 'sotto-flap-simulation', 1_000_000_000n, parseEther('0.001'), parseEther('0.004'), 4, 0n, closesAt]],
);
const setup = [
  call('confidential WBNB wrapper', issuer, wrappers, abi.wrappers, 'getOrCreate', [WBNB]),
  create('SottoFactory (WBNB)', artifact('SottoFactory'), ADDRESSES, [cwbnb, wrappers]),
  create('SottoLauncherFactory', artifact('flap/SottoLauncherFactory', 'SottoLauncherFactory'), ADDRESSES, [sottoFactory, WBNB]),
  call('Flap Portal: newLauncher', issuer, PORTAL, abi.portal, 'newLauncher', [factory, form]),
];
const launcher = (await simulate(setup)).at(-1).value;
const sale = (await simulate([...setup, call('sale', issuer, launcher, abi.launcher, 'sale')])).at(-1).value;

const bids = [];
for (const [n, [rung, budget]] of PLAN.entries()) {
  const who = bidders[n];
  const fhe = await makeFhe(who);
  const enc = await fhe.encryptBid(sale, who.address, rung, budget / RATE);
  fhe.dispose();
  bids.push(
    call(`bidder ${n + 1}: BNB to WBNB`, who, WBNB, abi.wbnb, 'deposit', [], SHIELD),
    call(`bidder ${n + 1}: approve`, who, WBNB, abi.wbnb, 'approve', [cwbnb, SHIELD]),
    call(`bidder ${n + 1}: wrap`, who, cwbnb, abi.cwbnb, 'wrap', [who.address, SHIELD]),
    call(`bidder ${n + 1}: allow the sale`, who, cwbnb, abi.cwbnb, 'setOperator', [sale, Number(closesAt)]),
    call(`bidder ${n + 1}: sealed bid`, who, sale, abi.sale, 'bid', [enc.rung, enc.budget, enc.proof]),
  );
}
const results = await simulate([...setup, ...bids], [
  call('close', issuer, sale, abi.sale, 'close'),
  call('bids counted', issuer, sale, abi.sale, 'bidCount'),
  call('phase', issuer, sale, abi.sale, 'phase'),
]);
const [bidCount, phase] = results.splice(-2).map((r) => Number(r.value));
if (bidCount !== PLAN.length || phase !== 1) throw new Error(`expected ${PLAN.length} bids and a clearing sale, got ${bidCount} and phase ${phase}`);

const total = results.reduce((sum, r) => sum + r.gas, 0n);
const report = [
  `Output of \`npm run flap:simulate\`, ${new Date().toISOString().slice(0, 10)}.`,
  'A simulation on live BSC testnet state (eth_simulateV1). Nothing was sent, so there are no transactions to look up.',
  "The Portal is Flap's own and the bids were encrypted by the live Zama testnet. It stops before decryption and launch.",
  '',
  `block ${block.number}, chain ${await publicClient.getChainId()}`,
  `Portal ${PORTAL}`,
  ...results.map((r) => `${r.label.padEnd(28)} success  gas ${String(r.gas).padStart(8)}`),
  `total gas ${total}`,
  `sale after close: ${bidCount} sealed bids, waiting for its three public numbers`,
  '',
].join('\n');
console.log(report);
writeFileSync(new URL('../docs/evidence/flap-simulation.txt', import.meta.url), report);
process.exit(0);
