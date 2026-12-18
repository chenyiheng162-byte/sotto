// Deploys the wrapper factory, the sale factory and the OpenFour curve module implementation.
import { accounts, artifact, chain, CUSDC, deploy, isLocal, link, publicClient, saveDeployment, USDC } from './lib.mjs';

const { deployer } = accounts();
console.log(`chain ${chain.id}, deployer ${deployer.address}`);
console.log('balance', await publicClient.getBalance({ address: deployer.address }), 'wei');

const step = async (label, art, args) => {
  const r = await deploy(deployer, art, args);
  console.log(label.padEnd(16), r.contractAddress, `gas ${r.gasUsed}`, link(r.transactionHash));
  return r;
};

let usdc = USDC;
let cusdc = CUSDC;
if (isLocal) {
  usdc = (await step('MockUSDC', artifact('mocks/MockUSDC', 'MockUSDC'))).contractAddress;
  cusdc = (await step('cUSDC', artifact('ConfidentialWrapper'), [usdc])).contractAddress;
}
const wrappers = await step('WrapperFactory', artifact('ConfidentialWrapper', 'ConfidentialWrapperFactory'));
const factory = await step('SottoFactory', artifact('SottoFactory'), [cusdc, wrappers.contractAddress]);
const curve = await step('SottoCurveModule', artifact('openfour/SottoCurveModule', 'SottoCurveModule'), [factory.contractAddress]);

saveDeployment({
  usdc, cusdc,
  wrappers: wrappers.contractAddress,
  factory: factory.contractAddress,
  curveModule: curve.contractAddress,
  fromBlock: Number(factory.blockNumber),
  txs: { wrappers: wrappers.transactionHash, factory: factory.transactionHash, curveModule: curve.transactionHash },
});
console.log('saved to web/src/deployments.json');
process.exit(0);
