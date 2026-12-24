// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

import {SottoSale} from "../SottoSale.sol";

/// @notice Fork-test helper: the public results of a settled sale, for writing over a sale clone's code.
/// @dev Everything is immutable, so it works whatever is in the storage underneath. `scripts/flap-fork.ts`
/// uses it to carry a result settled on one fork over to another. Never deploy it for real.
contract SettledSaleStub {
    IERC7984 private immutable _payToken;
    IERC7984ERC20Wrapper private immutable _saleToken;
    uint8 private immutable _rung;
    uint64 private immutable _price;
    uint64 private immutable _demandAt;
    uint64 private immutable _demandAbove;
    uint64 private immutable _raised;
    uint64 private immutable _soldUnits;
    uint256 public immutable bidCount;

    constructor(
        IERC7984 payToken_,
        IERC7984ERC20Wrapper saleToken_,
        SottoSale.Certificate memory c,
        uint256 bidCount_
    ) {
        _payToken = payToken_;
        _saleToken = saleToken_;
        _rung = c.rung;
        _price = c.price;
        _demandAt = c.demandAt;
        _demandAbove = c.demandAbove;
        _raised = c.raised;
        _soldUnits = c.soldUnits;
        bidCount = bidCount_;
    }

    function phase() external pure returns (SottoSale.Phase) {
        return SottoSale.Phase.Settled;
    }

    function certificate() external view returns (SottoSale.Certificate memory) {
        return SottoSale.Certificate(_rung, _price, _demandAt, _demandAbove, _raised, _soldUnits);
    }

    /// @dev Only the two token addresses are read by the Launcher.
    function config() external view returns (SottoSale.Config memory c) {
        c.payToken = _payToken;
        c.saleToken = _saleToken;
    }
}
