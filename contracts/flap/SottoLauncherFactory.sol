// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

import {SottoFactory} from "../SottoFactory.sol";
import {SottoLauncher, IWrappedNative} from "./SottoLauncher.sol";
import {FieldDescriptor, LauncherDataSchema} from "./vendor/IVaultSchemas.sol";
import {LauncherFactoryBase} from "./vendor/LauncherFactoryBase.sol";

/// @dev The two Portal views that say whether an ERC-20 may be used as a quote token. Kind 0 is the only
/// launch kind (`DIRECT_V2_POOL_TAX`).
interface IQuoteRegistry {
    function launchQuoteConfig(uint8 kind, address quoteToken) external view returns (bool enabled, uint256 quotePriceUsd);
    function quoteTokenCreationDisabled(address quoteToken) external view returns (bool);
}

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
    /// @notice A Sotto factory whose pay token is confidential WBNB (or, in the quote-token subclass, the
    /// confidential wrapper of an ERC-20 quote token).
    SottoFactory public immutable sottoFactory;
    IWrappedNative public immutable wbnb;
    /// @notice The ERC-20 under the pay token.
    IERC20 public immutable asset;
    /// @notice The pools' Flap quote token; address(0) = native BNB.
    address public immutable quoteToken;
    /// @notice `asset` units (wei for BNB) per confidential pay token base unit.
    uint256 public immutable quoteRate;

    error InvalidForm();
    error PayTokenNotWrappedNative();
    error QuoteNotEnabled(address quoteToken);
    error QuoteNot18Decimals(address quoteToken);
    error NotImmutable();

    constructor(SottoFactory sottoFactory_, IWrappedNative wbnb_) {
        IERC7984ERC20Wrapper pay = IERC7984ERC20Wrapper(address(sottoFactory_.payToken()));
        address underlying = pay.underlying();
        bool native = underlying == address(wbnb_);
        if (!native && !_allowsErc20Quote()) revert PayTokenNotWrappedNative();
        // The form and the description Flap reads both state amounts in 18 decimals.
        if (!native && IERC20Metadata(underlying).decimals() != 18) revert QuoteNot18Decimals(underlying);
        sottoFactory = sottoFactory_;
        wbnb = wbnb_;
        asset = IERC20(underlying);
        quoteToken = native ? address(0) : underlying;
        quoteRate = pay.rate();
        launcherImplementation = address(new SottoLauncher());
    }

    function launcherDataSchema() external pure virtual override returns (LauncherDataSchema memory schema) {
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
        _checkQuote();
        LaunchForm memory f = abi.decode(data, (LaunchForm));
        SottoLauncher.Config memory c = _toConfig(f);
        launcher = Clones.clone(launcherImplementation);
        SottoLauncher(payable(launcher)).initialize(_getHub(), _getGuardian(), creator, sottoFactory, asset, c);
    }

    /// @dev Overridden by {SottoQuoteLauncherFactory}. Pure, so the constructor may call it.
    function _allowsErc20Quote() internal pure virtual returns (bool) {
        return false;
    }

    /// @dev An ERC-20 quote is checked against the Portal every time a Launcher is created, because Flap
    /// can turn a quote token off at any time.
    function _checkQuote() private view {
        if (quoteToken == address(0)) return;
        IQuoteRegistry portal = IQuoteRegistry(_getHub());
        (bool enabled,) = portal.launchQuoteConfig(0, quoteToken);
        if (!enabled || portal.quoteTokenCreationDisabled(quoteToken)) revert QuoteNotEnabled(quoteToken);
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

        c.quoteToken = quoteToken;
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
