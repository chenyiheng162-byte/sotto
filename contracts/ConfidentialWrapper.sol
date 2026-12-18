// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";

/// @title Confidential (ERC-7984) wrapper of an ERC-20, with no owner and no privileged role
/// @notice Holders can unwrap to the plain ERC-20 at any time.
contract ConfidentialWrapper is ZamaMultiChainConfig, ERC7984ERC20Wrapper {
    constructor(
        IERC20Metadata underlying_
    )
        ERC7984(string.concat("Confidential ", underlying_.name()), string.concat("c", underlying_.symbol()), "")
        ERC7984ERC20Wrapper(underlying_)
    {}
}

/// @title Deploys at most one wrapper per ERC-20
contract ConfidentialWrapperFactory {
    mapping(address underlying => ConfidentialWrapper) public wrapperOf;

    event WrapperCreated(address indexed underlying, address indexed wrapper);

    function getOrCreate(IERC20Metadata underlying) external returns (ConfidentialWrapper wrapper) {
        wrapper = wrapperOf[address(underlying)];
        if (address(wrapper) == address(0)) {
            wrapper = new ConfidentialWrapper(underlying);
            wrapperOf[address(underlying)] = wrapper;
            emit WrapperCreated(address(underlying), address(wrapper));
        }
    }
}
