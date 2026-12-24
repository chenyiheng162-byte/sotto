// A plain local fork of BSC testnet for `REHEARSE=1 npm run flap:launch`. No FHEVM plugin, so Zama's host contracts
// on the fork are the deployed ones and nothing is put in their place.
//   npx hardhat node --config scripts/fork97.config.ts --fork https://bsc-testnet.publicnode.com --chain-id 97 --port 8597
import { defineConfig } from 'hardhat/config';

export default defineConfig({});
