// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

/// @notice Test helper: OpenFour's Core clones modules per token, so the tests do too.
contract CloneHelper {
    address public last;

    function clone(address implementation) external {
        last = Clones.clone(implementation);
    }
}
