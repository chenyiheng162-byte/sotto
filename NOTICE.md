# Third-party code

- `tsconfig.json` and the original project setup come from Zama's
  [fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template), BSD-3-Clause-Clear. Its license is in
  `docs/LICENSE.zama-template.txt`.
- `contracts/openfour/vendor/` holds unmodified interface files from
  [openfour-docs](https://github.com/four-meme-community/openfour-docs) (commit `079a45e`), MIT per their SPDX headers.
- `contracts/flap/vendor/` holds interface and base files from
  [FlapPoolLaunchVaultExample](https://github.com/flap-sh/FlapPoolLaunchVaultExample) (commit `29334f6`), MIT per their
  SPDX headers. Changes: import paths made relative, and `LauncherHelper.sol` uses OpenZeppelin `Strings` in place of
  solady `LibString`.
- npm dependencies keep their own licenses. `@fhevm/solidity` and `@zama-fhe/sdk` are BSD-3-Clause-Clear, which grants
  no patent rights. Check Zama's terms before commercial use.
- Fonts: Schibsted Grotesk and Spline Sans Mono, SIL Open Font License.
