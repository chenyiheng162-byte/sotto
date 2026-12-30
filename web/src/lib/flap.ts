// The Flap Pool Launch pages. On the local chain they run the whole flow against a stand-in Portal
// (`npm run flap:local`). On BSC testnet they use Flap's real Portal, up to the launch, once `npm run flap:testnet` has
// recorded a Launcher factory in deployments.json. Until then the page only reads.
import { createPublicClient, encodeAbiParameters, fallback, http, parseAbi, type Address, type Hex } from 'viem';
import { bscTestnet } from 'viem/chains';

import { deployment, isLocal, publicClient, rpcBackups } from './chain.ts';
import { loadSale, type Sale, Phase } from './sale.ts';

const env = import.meta.env;
export const flap = isLocal && env.VITE_FLAP_FACTORY
  ? {
    wbnb: env.VITE_FLAP_WBNB as Address,
    cwbnb: env.VITE_FLAP_CWBNB as Address,
    portal: env.VITE_FLAP_PORTAL as Address,
    factory: env.VITE_FLAP_FACTORY as Address,
  }
  : isLocal ? undefined : deployment?.flap;

/** Flap's Pool Launch Portal, the same address on BNB Chain and its testnet. */
export const FLAP_PORTAL: Address = '0x000042108465206185A077Edc3F3fd2b49060000';

export async function readFlapTestnet() {
  const client = createPublicClient({ chain: bscTestnet, transport: fallback([http('https://bsc-testnet.publicnode.com'), ...rpcBackups.map((u) => http(u))]) });
  const [block, code] = await Promise.all([client.getBlockNumber(), client.getCode({ address: FLAP_PORTAL })]);
  return { block, bytes: code ? (code.length - 2) / 2 : 0 };
}

export const portalAbi = parseAbi(['function newLauncher(address factory, bytes data) returns (address launcher)']);
export const launcherAbi = parseAbi([
  'event LauncherOpened(address indexed creator, address indexed sale, address indexed voucher)',
  'event ProceedsUnwrapping(bytes32 indexed unwrapRequestId)',
  'function sale() view returns (address)',
  'function voucher() view returns (address)',
  'function token() view returns (address)',
  'function pool() view returns (address)',
  'function stage() view returns (uint8)',
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function proceeds() view returns (uint256)',
  'function unwrapProceeds() returns (bytes32)',
  'function launch(bytes32 salt) returns (address, address)',
  'function redeem(uint256 amount) returns (uint256)',
  'function abort()',
]);

/** `SottoLauncherFactory.LaunchForm`, in schema order. */
export const encodeForm = (f: {
  name: string; symbol: string; floorRaise: bigint; ceilingRaise: bigint; closesAt: bigint;
}): Hex => encodeAbiParameters(
  [{ type: 'tuple', components: [
    { type: 'string' }, { type: 'string' }, { type: 'string' }, { type: 'uint256' }, { type: 'uint256' },
    { type: 'uint256' }, { type: 'uint16' }, { type: 'uint256' }, { type: 'uint256' },
  ] }],
  [[f.name, f.symbol, isLocal ? 'local-demo' : 'testnet-demo', 1_000_000_000n, f.floorRaise, f.ceilingRaise, 4, 0n, f.closesAt]],
);

export async function listLaunchers() {
  // Public testnet nodes limit how far back logs go, so there the page lists the recorded round.
  const found = isLocal
    ? (await publicClient.getLogs({ event: launcherAbi[0], fromBlock: 0n })).reverse().map((l) => l.address)
    : deployment?.flap ? [deployment.flap.launcher] : [];
  return Promise.all(found.map(async (address) => ({
    address,
    name: await publicClient.readContract({ address, abi: launcherAbi, functionName: 'name' }),
    symbol: await publicClient.readContract({ address, abi: launcherAbi, functionName: 'symbol' }),
  })));
}

export type Launch = {
  address: Address;
  sale: Sale;
  voucher: Address;
  stage: number;
  token: Address;
  pool: Address;
  /** Wei the settled sale owes the Launcher, and the WBNB it holds. */
  proceeds: bigint;
  held: bigint;
};

export async function loadLaunch(address: Address): Promise<Launch> {
  const at = { address, abi: launcherAbi } as const;
  const [saleAddress, voucher, stage, token, pool] = await Promise.all([
    publicClient.readContract({ ...at, functionName: 'sale' }),
    publicClient.readContract({ ...at, functionName: 'voucher' }),
    publicClient.readContract({ ...at, functionName: 'stage' }),
    publicClient.readContract({ ...at, functionName: 'token' }),
    publicClient.readContract({ ...at, functionName: 'pool' }),
  ]);
  const sale = await loadSale(saleAddress);
  // `proceeds` reverts until the sale has settled. After that a failed read must not pass for "owes nothing".
  const proceeds = sale.phase === Phase.Settled ? await publicClient.readContract({ ...at, functionName: 'proceeds' }) : 0n;
  const held = await publicClient.readContract({
    address: flap!.wbnb, abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
    functionName: 'balanceOf', args: [address],
  });
  return { address, sale, voucher, stage, token, pool, proceeds, held };
}
