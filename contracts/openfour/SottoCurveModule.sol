// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SottoFactory} from "../SottoFactory.sol";
import {SottoSale} from "../SottoSale.sol";
import {IOpenFourCurveModule} from "./vendor/interfaces/IOpenFourCurveModule.sol";
import {IOpenFourModuleSchema} from "./vendor/interfaces/IOpenFourModuleSchema.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "./vendor/libraries/OpenFourTypes.sol";

/// @title SottoCurveModule - an OpenFour curve whose price comes from a sealed Sotto round
/// @notice Fills OpenFour's Curve slot. While the sealed round is running nothing can trade, so there is
/// nothing to snipe. Once the round is settled, the public OpenFour round opens at the certified clearing
/// price (plus an optional premium). Buy-only: selling back is left to the market after migration.
/// @dev Holds no funds and no trade history, as OpenFour requires of curve modules.
contract SottoCurveModule is Initializable, IOpenFourCurveModule, IOpenFourModuleSchema {
    uint256 private constant TOKEN_UNIT = 1e18;
    uint256 private constant BPS = 10_000;
    uint16 public constant MAX_PREMIUM_BPS = 10_000;

    struct Params {
        address sale; // a SottoSale created by `factory`
        uint8 quoteDecimals; // decimals of the OpenFour quote asset (same currency as the Sotto pay token)
        uint16 premiumBps; // added on top of the clearing price, so early sealed bidders are not undercut
    }

    /// @notice Only sales from this factory are accepted. Set once on the implementation, shared by clones.
    SottoFactory public immutable factory;

    address public boundToken;
    address public fourCore;
    Params public params;
    bytes private _initParams;
    string private _moduleVersion;

    error InvalidParams();
    error WrongToken();

    constructor(SottoFactory factory_) {
        factory = factory_;
        _disableInitializers();
    }

    function init(
        address token,
        address fourCore_,
        OpenFourTypes.TokenCreateParams calldata,
        bytes calldata rawParams,
        string calldata moduleVersion_
    ) external override initializer {
        Params memory p = abi.decode(rawParams, (Params));
        if (token == address(0) || fourCore_ == address(0)) revert InvalidParams();
        if (!factory.isSale(p.sale) || p.premiumBps > MAX_PREMIUM_BPS || p.quoteDecimals > 18) revert InvalidParams();
        boundToken = token;
        fourCore = fourCore_;
        params = p;
        _initParams = rawParams;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.curve.sotto_clearing";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    /// @notice Quote units per whole token, or 0 while the sealed round has no certified price.
    function price() public view returns (uint256) {
        SottoSale sale = SottoSale(params.sale);
        if (sale.phase() != SottoSale.Phase.Settled) return 0;
        SottoSale.Config memory c = sale.config();
        uint256 perLot = uint256(sale.certificate().price) * (BPS + params.premiumBps) * 10 ** params.quoteDecimals;
        // perLot is per `lotUnits` wrapper units; scale to one whole token and drop the pay token's decimals.
        return
            Math.mulDiv(
                perLot,
                10 ** IERC20Metadata(address(c.saleToken)).decimals(),
                uint256(c.lotUnits) * 10 ** IERC20Metadata(address(c.payToken)).decimals() * BPS,
                Math.Rounding.Ceil
            );
    }

    function evaluate(
        OpenFourTypes.CurveContext calldata ctx
    ) external view override returns (OpenFourTypes.CurveResult memory) {
        if (ctx.token != boundToken) revert WrongToken();
        uint256 p = price();
        if (p == 0) return OpenFourTypes.CurveResult(false, 0, 0, "Sealed round not settled");
        if (!ctx.isBuy) return OpenFourTypes.CurveResult(false, 0, 0, "Sell not enabled");
        if (ctx.amount == 0) return OpenFourTypes.CurveResult(false, 0, 0, "amount is zero");
        if (ctx.remainingForSale < ctx.amount) {
            return OpenFourTypes.CurveResult(false, 0, 0, "Insufficient supply for sale");
        }
        return OpenFourTypes.CurveResult(true, _quote(ctx.amount, p), 0, "");
    }

    function evaluateReverse(
        address token,
        bool isBuy,
        uint256 quoteBudget,
        uint256 remainingForSale,
        uint256,
        uint256
    ) external view override returns (uint256 tokenAmount, uint256 curveQuote) {
        if (token != boundToken) revert WrongToken();
        uint256 p = price();
        if (!isBuy || p == 0) return (0, 0);
        tokenAmount = Math.min(Math.mulDiv(quoteBudget, TOKEN_UNIT, p), remainingForSale);
        curveQuote = _quote(tokenAmount, p);
    }

    function getInitialPrice() external view override returns (uint256) {
        return price();
    }

    function getLastPrice(address token, uint256, uint256) external view override returns (uint256) {
        if (token != boundToken) revert WrongToken();
        return price();
    }

    function getLiquiditySnapshot(
        address token,
        uint256 remainingForSale,
        uint256 totalRaised
    ) external view override returns (OpenFourTypes.CurveLiquiditySnapshot memory snapshot) {
        if (token != boundToken) revert WrongToken();
        snapshot.lastPrice = price();
        snapshot.available = snapshot.lastPrice != 0;
        snapshot.remainingForSale = remainingForSale;
        snapshot.totalRaised = totalRaised;
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](3);
        p[0] = ParamDescriptor("sale", "address", 0, false, "Sotto sale", "", "Sealed round that sets the price", "", "");
        p[1] = ParamDescriptor("quoteDecimals", "uint8", 0, false, "Quote asset decimals", "18", "", "0", "18");
        p[2] = ParamDescriptor("premiumBps", "uint16", 0, true, "Premium (bps)", "0", "0-10000 bps", "0", "10000");
        return ModuleEncodeSchema("curve", 1, p);
    }

    /// @dev Rounds up, so the public round can never buy below the certified price.
    function _quote(uint256 amount, uint256 p) private pure returns (uint256) {
        return Math.mulDiv(amount, p, TOKEN_UNIT, Math.Rounding.Ceil);
    }
}
