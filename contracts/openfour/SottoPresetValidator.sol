// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SottoFactory} from "../SottoFactory.sol";
import {SottoSale} from "../SottoSale.sol";
import {IOpenFourPresetValidator} from "./vendor/interfaces/IOpenFourPresetValidator.sol";
import {OpenFourTypes} from "./vendor/libraries/OpenFourTypes.sol";

/// @title SottoPresetValidator - create-time checks for a preset whose curve is SottoCurveModule
/// @notice OpenFour fixes a token's raise when it is created. This ties that number to the sealed round: the certified
/// price if the round has settled, otherwise the top of the ladder, which no clearing price can exceed.
contract SottoPresetValidator is IOpenFourPresetValidator {
    uint256 private constant TOKEN_UNIT = 1e18;
    uint256 private constant BPS = 10_000;

    SottoFactory public immutable factory;

    error UnknownSale();
    error RaiseMismatch(uint256 expected);

    constructor(SottoFactory factory_) {
        factory = factory_;
    }

    function validate(uint256, OpenFourTypes.TokenInitParams calldata params) external view override {
        (address at, uint8 quoteDecimals, uint16 premiumBps) = abi.decode(params.curveParams, (address, uint8, uint16));
        if (!factory.isSale(at)) revert UnknownSale();
        uint256 expected = raiseFor(SottoSale(at), params.saleAmount, quoteDecimals, premiumBps);
        if (params.raiseAmount != expected) revert RaiseMismatch(expected);
    }

    /// @notice The raise to declare for selling `saleAmount` (18-decimal token units) after `sale`.
    function raiseFor(
        SottoSale sale,
        uint256 saleAmount,
        uint8 quoteDecimals,
        uint16 premiumBps
    ) public view returns (uint256) {
        SottoSale.Config memory c = sale.config();
        uint64 perLot;
        if (sale.phase() == SottoSale.Phase.Settled) {
            perLot = sale.certificate().price;
        } else {
            uint64[] memory ladder = sale.ladder();
            perLot = ladder[ladder.length - 1];
        }
        // Same rounding as SottoCurveModule: price per whole token first, then the amount, both up.
        uint256 price = Math.mulDiv(
            uint256(perLot) * (BPS + premiumBps) * 10 ** quoteDecimals,
            10 ** IERC20Metadata(address(c.saleToken)).decimals(),
            uint256(c.lotUnits) * 10 ** IERC20Metadata(address(c.payToken)).decimals() * BPS,
            Math.Rounding.Ceil
        );
        return Math.mulDiv(saleAmount, price, TOKEN_UNIT, Math.Rounding.Ceil);
    }
}
