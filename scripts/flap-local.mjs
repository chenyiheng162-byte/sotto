// Sets up the Flap pages on the local chain of `npm run chain`: a stand-in WBNB, a stand-in Pool Launch Portal
// (contracts/mocks/MockPoolPortal.sol, not Flap's) and the Launcher factory. FHE is Hardhat's mock there.
// Uses only Hardhat's public test account. Writes web/.env.local (ignored by git).
import { writeFileSync } from 'node:fs';

process.env.CHAIN = 'local';
const { accounts, artifact, deploy, publicClient } = await import('./lib.mjs');
const { deployer } = accounts();
const put = async (file, contract, args) => (await deploy(deployer, artifact(file, contract), args)).contractAddress;

const wbnb = await put('mocks/MockWBNB', 'MockWBNB');
const wrappers = await put('ConfidentialWrapper', 'ConfidentialWrapperFactory');
const wrapperArt = artifact('ConfidentialWrapper', 'ConfidentialWrapperFactory');
const { walletFor } = await import('./lib.mjs');
await publicClient.waitForTransactionReceipt({
  hash: await walletFor(deployer).writeContract({ address: wrappers, abi: wrapperArt.abi, functionName: 'getOrCreate', args: [wbnb] }),
});
const cwbnb = await publicClient.readContract({ address: wrappers, abi: wrapperArt.abi, functionName: 'wrapperOf', args: [wbnb] });
const sottoFactory = await put('SottoFactory', 'SottoFactory', [cwbnb, wrappers]);
const portal = await put('mocks/MockPoolPortal', 'MockPoolPortal');
const factory = await put('mocks/SottoLauncherFactoryHarness', 'SottoLauncherFactoryHarness', [sottoFactory, wbnb, portal, deployer.address]);

const env = { VITE_FLAP_WBNB: wbnb, VITE_FLAP_CWBNB: cwbnb, VITE_FLAP_PORTAL: portal, VITE_FLAP_FACTORY: factory };
writeFileSync(new URL('../web/.env.local', import.meta.url), Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''));
console.log(env);
