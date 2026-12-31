// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

import {Distribution, DistributionTarget} from "../flap/vendor/Distribution.sol";
import {ILauncherDescription, ILauncherFactory} from "../flap/vendor/ILauncher.sol";
import {IPortalTypes} from "../flap/vendor/IPortal.sol";
import {IStrategy} from "../flap/vendor/IStrategy.sol";

contract MockPoolToken is ERC20 {
    constructor(string memory name_, string memory symbol_, uint256 supply) ERC20(name_, symbol_) {
        _mint(msg.sender, supply);
    }
}

/// @notice Test helper: the parts of Flap's Pool Launch Portal that a Launcher touches, with the rules
/// from its guide that matter here. It is a stand-in; `scripts/flap-fork.mjs` runs the real one.
contract MockPoolPortal {
    mapping(address launcher => address factory) public factoryOf;
    mapping(address launcher => bool) public launchedBy;
    string public lastDescription;
    bool public rejecting;
    bool public silent;
    mapping(address quoteToken => bool) public quoteEnabled;
    mapping(address quoteToken => bool) public quoteTokenCreationDisabled;
    address public lastQuoteToken;

    // The last launch, for assertions.
    address public lastToken;
    uint256 public poolQuote;
    uint256 public poolToken;
    uint256 public totalSupply;
    bytes32 public lastSalt;
    bytes public lastExtensionData;

    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher) {
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
        factoryOf[launcher] = factory;
        lastDescription = ILauncherDescription(launcher).description();
    }

    /// @dev Stands in for a paused Portal or a raise under the creation floor.
    function setRejecting(bool value) external {
        rejecting = value;
    }

    /// @dev A Portal that reports a token without ever calling the Launcher's distribution callback.
    function setSilent(bool value) external {
        silent = value;
    }

    function setQuote(address quoteToken, bool enabled, bool creationDisabled) external {
        quoteEnabled[quoteToken] = enabled;
        quoteTokenCreationDisabled[quoteToken] = creationDisabled;
    }

    function launchQuoteConfig(uint8, address quoteToken) external view returns (bool enabled, uint256 quotePriceUsd) {
        return (quoteToken == address(0) || quoteEnabled[quoteToken], 1e18);
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        require(!rejecting, "rejected");
        if (silent) return (address(this), address(this));
        require(factoryOf[msg.sender] != address(0) && !launchedBy[msg.sender], "not a fresh launcher");
        require(p.poolQuote > 0, "value");
        if (p.quoteToken == address(0)) {
            require(msg.value == p.poolQuote, "value");
        } else {
            require(msg.value == 0 && quoteEnabled[p.quoteToken], "quote");
            require(ERC20(p.quoteToken).transferFrom(msg.sender, address(this), p.poolQuote), "pull");
        }
        lastQuoteToken = p.quoteToken;
        require(p.poolToken > 0 && p.poolToken + d.amount == p.totalSupply, "supply");
        require(d.target == DistributionTarget.EXPLICIT && d.strategy == msg.sender, "distribution");
        uint256 bps;
        for (uint256 i; i < p.feeConfigs.length; ++i) bps += p.feeConfigs[i].bps;
        require(bps == 10_000 && p.buyTaxRate <= 1000 && p.sellTaxRate <= 1000, "tax");
        launchedBy[msg.sender] = true;

        MockPoolToken t = new MockPoolToken(p.name, p.symbol, p.totalSupply);
        t.approve(d.strategy, d.amount);
        IStrategy(d.strategy).initializeDistribution(address(t), d.amount, d.configData, p.salt);
        require(t.balanceOf(address(this)) == p.poolToken, "remainder");

        (lastToken, poolQuote, poolToken, totalSupply) = (address(t), p.poolQuote, p.poolToken, p.totalSupply);
        (lastSalt, lastExtensionData) = (p.salt, p.extensionData);
        return (address(t), address(uint160(address(t)) + 1));
    }
}
