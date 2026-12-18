// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test helper: a hostile token whose owner can stop every transfer.
contract FreezableToken is ERC20("Freezable", "FRZ") {
    bool public frozen;

    constructor() {
        _mint(msg.sender, 10 ** 27);
    }

    function setFrozen(bool value) external {
        frozen = value;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!frozen, "frozen");
        super._update(from, to, value);
    }
}
