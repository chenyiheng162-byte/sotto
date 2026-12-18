import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { defineConfig } from 'hardhat/config';

const settings = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun', viaIR: true } as const;

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: {
    profiles: {
      default: { version: '0.8.27', settings },
      production: { version: '0.8.27', settings },
    },
  },
  networks: {
    hardhatMainnet: { type: 'edr-simulated', chainType: 'l1' },
    // Used only to verify sources; the scripts send the transactions.
    bscTestnet: { type: 'http', chainType: 'l1', chainId: 97, url: 'https://bsc-testnet.publicnode.com' },
    localhost: { type: 'http', chainType: 'l1', chainId: 31337, url: 'http://127.0.0.1:8545' },
  },
});
