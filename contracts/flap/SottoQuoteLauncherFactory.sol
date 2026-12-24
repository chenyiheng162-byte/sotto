// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SottoFactory} from "../SottoFactory.sol";
import {IWrappedNative} from "./SottoLauncher.sol";
import {SottoLauncherFactory} from "./SottoLauncherFactory.sol";
import {FieldDescriptor, LauncherDataSchema} from "./vendor/IVaultSchemas.sol";

/// @title SottoQuoteLauncherFactory - sealed-bid launches priced in an ERC-20 quote token
/// @notice Same Launchers as {SottoLauncherFactory}. The Sotto factory's pay token wraps a token the Portal
/// has enabled as a quote token (checked at every creation), bids are placed in it, and the pool is
/// paired with it. Amounts in the form are in that token, which must have 18 decimals or fewer.
contract SottoQuoteLauncherFactory is SottoLauncherFactory {
    constructor(SottoFactory sottoFactory_, IWrappedNative wbnb_) SottoLauncherFactory(sottoFactory_, wbnb_) {}

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description = "Sealed-bid launch priced in a quote token: encrypted bids, one price for every winner";
        schema.fields = new FieldDescriptor[](9);
        schema.fields[0] = FieldDescriptor("name", "string", "Token name", 0);
        schema.fields[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        schema.fields[2] = FieldDescriptor("meta", "metadata", "Token details", 0);
        schema.fields[3] = FieldDescriptor("tokensForSale", "uint256", "Tokens in the sealed round (multiple of 1000)", 0);
        schema.fields[4] = FieldDescriptor("floorRaise", "uint256", "Quote tokens raised if all sell at the lowest price", 18);
        schema.fields[5] = FieldDescriptor("ceilingRaise", "uint256", "Quote tokens raised if all sell at the highest price", 18);
        schema.fields[6] = FieldDescriptor("priceSteps", "select:uint16:4,8,16", "Number of price steps", 0);
        schema.fields[7] = FieldDescriptor("minRaise", "uint256", "Refund everyone below this raise", 18);
        schema.fields[8] = FieldDescriptor("closesAt", "time", "Bidding closes", 0);
    }

    function _allowsErc20Quote() internal pure override returns (bool) {
        return true;
    }
}
