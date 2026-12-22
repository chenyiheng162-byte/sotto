// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {SottoFactory} from "../SottoFactory.sol";
import {SottoLauncher, IWrappedNative} from "./SottoLauncher.sol";
import {FieldDescriptor, LauncherDataSchema} from "./vendor/IVaultSchemas.sol";
import {LauncherFactoryBase} from "./vendor/LauncherFactoryBase.sol";

/// @title SottoLauncherFactory - the Flap Pool Launch entry point for sealed-bid launches
/// @notice Create a Launcher with `Portal.newLauncher(this, abi.encode(LaunchForm))`. No owner, no fees,
/// no upgrade path: Launchers are immutable clones.
contract SottoLauncherFactory is LauncherFactoryBase {
    /// @notice What `Portal.newLauncher` carries, in the order of {launcherDataSchema}.
    struct LaunchForm {
        string name;
        string symbol;
        string meta;
        uint256 tokensForSale; // whole tokens, a multiple of 1000
        uint256 floorRaise; // wei raised if everything sells at the lowest price
        uint256 ceilingRaise; // wei raised if everything sells at the highest price
        uint16 priceSteps; // 2 to 16 prices, evenly spaced between the two
        uint256 minRaise; // wei below which every bid is refunded
        uint256 closesAt; // unix seconds
    }

    /// @notice Flap allows 1e15 tokens at most, and a launch mints twice what the sealed round sells.
    uint256 public constant MAX_TOKENS_FOR_SALE = 5e14;

    address public immutable launcherImplementation;
    /// @notice A Sotto factory whose pay token is confidential WBNB.
    SottoFactory public immutable sottoFactory;
    IWrappedNative public immutable wbnb;
    /// @notice Wei per confidential WBNB base unit.
    uint256 public immutable quoteRate;

    error InvalidForm();
    error PayTokenNotWrappedNative();
    error NotImmutable();

    constructor(SottoFactory sottoFactory_, IWrappedNative wbnb_) {
        IERC7984ERC20Wrapper pay = IERC7984ERC20Wrapper(address(sottoFactory_.payToken()));
        if (pay.underlying() != address(wbnb_)) revert PayTokenNotWrappedNative();
        sottoFactory = sottoFactory_;
        wbnb = wbnb_;
        quoteRate = pay.rate();
        launcherImplementation = address(new SottoLauncher());
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description = "Sealed-bid launch: encrypted bids in confidential WBNB, one price for every winner";
        schema.fields = new FieldDescriptor[](9);
        schema.fields[0] = FieldDescriptor("name", "string", "Token name", 0);
        schema.fields[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        schema.fields[2] = FieldDescriptor("meta", "metadata", "Token details", 0);
        schema.fields[3] = FieldDescriptor("tokensForSale", "uint256", "Tokens in the sealed round (multiple of 1000)", 0);
        schema.fields[4] = FieldDescriptor("floorRaise", "amount:BNB", "BNB raised if all sell at the lowest price", 18);
        schema.fields[5] = FieldDescriptor("ceilingRaise", "amount:BNB", "BNB raised if all sell at the highest price", 18);
        schema.fields[6] = FieldDescriptor("priceSteps", "select:uint16:4,8,16", "Number of price steps", 0);
        schema.fields[7] = FieldDescriptor("minRaise", "amount:BNB", "Refund everyone below this raise", 18);
        schema.fields[8] = FieldDescriptor("closesAt", "time", "Bidding closes", 0);
    }

    /// @dev Launchers are immutable, so there is nothing to upgrade.
    function upgradeVaultImplementation(address) external view override onlyGuardian {
        revert NotImmutable();
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        if (msg.value != 0) revert InvalidForm();
        LaunchForm memory f = abi.decode(data, (LaunchForm));
        SottoLauncher.Config memory c = _toConfig(f);
        launcher = Clones.clone(launcherImplementation);
        SottoLauncher(payable(launcher)).initialize(_getHub(), _getGuardian(), creator, sottoFactory, wbnb, c);
    }

    /// @dev Turns the two raises into an evenly spaced price ladder. The sale itself rejects a ladder that
    /// is not strictly increasing, a past deadline and a minimum raise it could never reach.
    function _toConfig(LaunchForm memory f) private view returns (SottoLauncher.Config memory c) {
        uint256 lots = 1000; // SottoLauncher.LOTS
        uint256 n = f.priceSteps;
        uint256 perLot = f.tokensForSale / lots;
        if (perLot == 0 || f.tokensForSale % lots != 0 || f.tokensForSale > MAX_TOKENS_FOR_SALE) revert InvalidForm();
        if (n < 2 || n > 16 || f.floorRaise >= f.ceilingRaise || f.closesAt > type(uint48).max) revert InvalidForm();
        uint256 unit = quoteRate * lots; // wei of raise per base unit of lot price
        if (f.ceilingRaise / unit > type(uint64).max / lots || f.minRaise > f.ceilingRaise) revert InvalidForm();

        c.name = f.name;
        c.symbol = f.symbol;
        c.meta = f.meta;
        c.tokensPerLot = uint64(perLot);
        // Rounded up, so a sale that clears the minimum never raises less than what was asked for.
        c.minRaise = uint64((f.minRaise + quoteRate - 1) / quoteRate);
        c.closesAt = uint48(f.closesAt);
        c.ladder = new uint64[](n);
        for (uint256 k; k < n; ++k) {
            c.ladder[k] = uint64((f.floorRaise + ((f.ceilingRaise - f.floorRaise) * k) / (n - 1)) / unit);
        }
    }
}
