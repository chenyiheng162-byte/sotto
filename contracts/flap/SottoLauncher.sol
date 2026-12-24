// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {LaunchToken} from "../LaunchToken.sol";
import {SottoFactory} from "../SottoFactory.sol";
import {SottoSale} from "../SottoSale.sol";
import {Distribution, DistributionTarget} from "./vendor/Distribution.sol";
import {IPortal, IPortalTypes} from "./vendor/IPortal.sol";
import {IStrategy} from "./vendor/IStrategy.sol";
import {LaunchExtensionHelper} from "./vendor/LaunchExtensionHelper.sol";
import {LauncherBase} from "./vendor/LauncherBase.sol";
import {LauncherDescription} from "./vendor/LauncherHelper.sol";

interface IWrappedNative is IERC20 {
    function withdraw(uint256 amount) external;
}

/// @title SottoLauncher - a Flap Pool Launch whose raise is a sealed-bid Sotto sale
/// @notice Flap creates the token only at the moment of launch, so the sealed round sells a voucher that
/// is redeemed 1:1 for the Flap token. Bids are in a confidential wrapper of the quote asset: WBNB for a
/// native-BNB pool, or an ERC-20 the Portal has enabled as a quote token. Once the sale settles, what it
/// raised seeds the token's DEX pool through Flap's Pool Launch Portal, so the pool opens at the price
/// the sealed round certified. If the launch does not happen in time, vouchers are redeemed for the
/// raise instead.
/// @dev One Launcher per launch, a minimal-proxy clone. It is the sale's issuer and has no owner. The
/// only privileged call is {abort} by the Flap Guardian, which can do nothing but open refunds.
contract SottoLauncher is LauncherBase, Initializable, ReentrancyGuard, IStrategy {
    using SafeERC20 for IERC20;

    enum Stage {
        Selling, // the sealed round is open, clearing, or waiting for the launch
        Launched, // vouchers redeem for the Flap token
        Refunding // vouchers redeem for the raise (WBNB or the quote token), pro rata
    }

    struct Config {
        string name;
        string symbol;
        string meta; // Flap token metadata CID
        uint64 tokensPerLot; // whole tokens
        uint64 minRaise; // confidential pay token base units (1e-6 BNB or quote token)
        uint48 closesAt;
        uint64[] ladder; // confidential pay token base units per lot
        address quoteToken; // Flap quote token of the pool; address(0) = native BNB
    }

    /// @notice Lots in every sale. Prices are quoted per lot.
    uint64 public constant LOTS = 1000;
    /// @notice After bidding closes, how long the launch may take before anyone can open refunds.
    /// Longer than the sale's own settlement grace, so a slow settlement can still be launched.
    uint256 public constant LAUNCH_GRACE = 14 days;
    uint16 public constant TAX_BPS = 100; // 1% on pool buys and sells, all of it added to liquidity
    uint32 public constant TAX_DURATION = 30 days;
    uint32 public constant ANTI_FARMER_DURATION = 1 days;
    address private constant DEAD = 0x000000000000000000000000000000000000dEaD;

    address public hub;
    address public guardianAddress;
    address public creator;
    /// @notice The ERC-20 under the confidential pay token: WBNB, or the quote token.
    IERC20 public asset;
    /// @notice The pool's Flap quote token; address(0) = native BNB.
    address public quoteToken;
    SottoSale public sale;
    LaunchToken public voucher;
    uint48 public closesAt;
    uint64 public tokensPerLot;
    uint64 public minRaise;
    uint64 private _floorPrice;

    string public name;
    string public symbol;
    string public meta;

    Stage public stage;
    address public token;
    address public pool;
    /// @notice Set by {abort}: the raise (WBNB or quote token) shared by the vouchers, and the vouchers the sale sold.
    uint256 public refundPot;
    uint256 public refundSupply;

    bool private _launching;
    uint256 private _sold; // vouchers sold, in voucher base units

    event LauncherOpened(address indexed creator, address indexed sale, address indexed voucher);
    event ProceedsUnwrapping(bytes32 indexed unwrapRequestId);
    event Launched(address indexed token, address indexed pool, uint256 poolQuote, uint256 poolToken);
    event Aborted(uint256 refundPot, uint256 refundSupply);
    event Redeemed(address indexed account, uint256 vouchers, uint256 paid);

    error InvalidConfig();
    error WrongStage(Stage current);
    error SaleNotSettled();
    error ProceedsMissing(uint256 held, uint256 needed);
    error GraceNotOver();
    error UnexpectedDistribution();
    error NothingToRedeem();
    error UnexpectedNative();

    constructor() {
        _disableInitializers();
    }

    /// @notice Called once by the factory, in the transaction that clones this Launcher.
    function initialize(
        address hub_,
        address guardian_,
        address creator_,
        SottoFactory sottoFactory,
        IERC20 asset_,
        Config calldata c
    ) external initializer {
        if (hub_ == address(0) || creator_ == address(0)) revert InvalidConfig();
        if (bytes(c.name).length == 0 || bytes(c.symbol).length == 0 || c.ladder.length == 0) revert InvalidConfig();
        hub = hub_;
        guardianAddress = guardian_;
        creator = creator_;
        asset = asset_;
        quoteToken = c.quoteToken;
        closesAt = c.closesAt;
        tokensPerLot = c.tokensPerLot;
        minRaise = c.minRaise;
        _floorPrice = c.ladder[0];
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;

        uint256 forSale = uint256(LOTS) * c.tokensPerLot * 1e18;
        LaunchToken v = new LaunchToken(
            string.concat(c.name, " launch voucher"),
            string.concat("v", c.symbol),
            forSale,
            address(this)
        );
        voucher = v;
        IERC20(address(v)).forceApprove(address(sottoFactory), forSale);
        // The sale validates lots, ladder, timing and the minimum raise.
        SottoSale s = sottoFactory.sellExisting(
            IERC20Metadata(address(v)),
            SottoFactory.Terms({
                lots: LOTS,
                tokensPerLot: c.tokensPerLot,
                minRaise: c.minRaise,
                opensAt: 0,
                closesAt: c.closesAt,
                ladder: c.ladder,
                metadata: c.meta
            })
        );
        sale = s;
        emit LauncherOpened(creator_, address(s), address(v));
    }

    // ---------------------------------------------------------------------------------------------
    // After the sealed round
    // ---------------------------------------------------------------------------------------------

    /// @notice Start turning the confidential raise into WBNB or the quote token. Callable by anyone once the sale has
    /// settled. Finish by calling `finalizeUnwrap` on the confidential wrapper with the returned id
    /// and the key-management network's signed cleartext.
    function unwrapProceeds() external nonReentrant returns (bytes32 unwrapRequestId) {
        if (sale.phase() != SottoSale.Phase.Settled) revert SaleNotSettled();
        // The overload that takes a handle this contract already holds is not part of the interface.
        ERC7984ERC20Wrapper cAsset = ERC7984ERC20Wrapper(address(sale.config().payToken));
        euint64 balance = cAsset.confidentialBalanceOf(address(this));
        unwrapRequestId = cAsset.unwrap(address(this), address(this), balance);
        emit ProceedsUnwrapping(unwrapRequestId);
    }

    /// @notice The raise, in `asset` units, that the settled sale paid this Launcher, computed from the public certificate.
    /// The sale holds back one base unit (1e-6 BNB) per bid against rounding when it sold out.
    function proceeds() public view returns (uint256) {
        if (sale.phase() != SottoSale.Phase.Settled) revert SaleNotSettled();
        SottoSale.Certificate memory c = sale.certificate();
        bool soldOut = c.demandAt >= uint256(LOTS) * c.price;
        uint256 reserve = soldOut ? Math.min(sale.bidCount(), c.raised) : 0;
        return (c.raised - reserve) * _quoteRate();
    }

    /// @notice Launch on Flap: the whole raise becomes the pool's quote side (BNB or the quote token), at the certified price.
    /// Callable by anyone.
    /// @param salt CREATE2 salt whose token address ends in 7777, as the Portal requires.
    function launch(bytes32 salt) external nonReentrant returns (address token_, address pool_) {
        if (stage != Stage.Selling) revert WrongStage(stage);
        uint256 quote = proceeds();
        uint256 held = asset.balanceOf(address(this));
        if (held < quote) revert ProceedsMissing(held, quote);

        SottoSale.Certificate memory c = sale.certificate();
        uint256 rate = sale.config().saleToken.rate();
        _sold = c.soldUnits * rate;
        // Tokens that `quote` buys at the certified price. Rounded down, so the pool never opens below it.
        uint256 poolToken = Math.mulDiv(quote, uint256(tokensPerLot) * 1e18, uint256(c.price) * _quoteRate());

        IPortalTypes.CreateTaxTokenParams memory p = _params(salt, quote, poolToken);
        Distribution memory d = Distribution({
            target: DistributionTarget.EXPLICIT,
            strategy: address(this),
            amount: uint128(p.totalSupply - poolToken),
            configData: ""
        });
        IPortalTypes.CreatorBuyParams memory noBuy;

        stage = Stage.Launched;
        uint256 value;
        if (quoteToken == address(0)) {
            IWrappedNative(address(asset)).withdraw(quote);
            value = quote;
        } else {
            asset.forceApprove(hub, quote); // the Portal pulls the quote token during the launch
        }
        _launching = true;
        (token_, pool_) = IPortal(hub).launchTaxTokenV2{value: value}(p, d, noBuy);
        _launching = false;

        if (token != token_) revert UnexpectedDistribution();
        pool = pool_;
        emit Launched(token_, pool_, quote, poolToken);
    }

    /// @inheritdoc IStrategy
    /// @dev Portal callback inside {launch}. Keeps one token per voucher sold and burns the rest.
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32) external onlyHub {
        if (!_launching || token != address(0) || token_ == address(0) || amount < _sold) {
            revert UnexpectedDistribution();
        }
        token = token_;
        IERC20(token_).safeTransferFrom(msg.sender, address(this), amount);
        if (amount > _sold) IERC20(token_).safeTransfer(DEAD, amount - _sold);
        emit FlapDistributionInitialized(token_, amount);
    }

    /// @notice Give up on the launch and share the raise among the vouchers. Anyone may call once the
    /// grace period is over; the Flap Guardian may call earlier.
    function abort() external nonReentrant {
        if (stage != Stage.Selling) revert WrongStage(stage);
        if (msg.sender != _getGuardian() && block.timestamp < uint256(closesAt) + LAUNCH_GRACE) revert GraceNotOver();
        uint256 quote = proceeds();
        uint256 held = asset.balanceOf(address(this));
        if (held < quote) revert ProceedsMissing(held, quote);
        stage = Stage.Refunding;
        refundPot = quote;
        refundSupply = sale.certificate().soldUnits * sale.config().saleToken.rate();
        emit Aborted(quote, refundSupply);
    }

    /// @notice Hand in vouchers: the Flap token 1:1 after a launch, or a share of the raise after an abort.
    /// @dev A winner first unwraps their confidential voucher, which makes the amount they unwrap public.
    function redeem(uint256 amount) external nonReentrant returns (uint256 paid) {
        Stage s = stage;
        if (s == Stage.Selling) revert WrongStage(s);
        paid = s == Stage.Launched ? amount : Math.mulDiv(amount, refundPot, refundSupply);
        if (paid == 0) revert NothingToRedeem();
        IERC20(address(voucher)).safeTransferFrom(msg.sender, address(this), amount);
        IERC20(s == Stage.Launched ? token : address(asset)).safeTransfer(msg.sender, paid);
        emit Redeemed(msg.sender, amount, paid);
    }

    /// @dev Only WBNB unwrapping may send BNB here, and only on a native-BNB Launcher.
    receive() external payable {
        if (quoteToken != address(0) || msg.sender != address(asset)) revert UnexpectedNative();
    }

    // ---------------------------------------------------------------------------------------------
    // Flap
    // ---------------------------------------------------------------------------------------------

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardianAddress;
    }

    /// @dev Read by the Portal at creation. The raise shown is the minimum, or what selling every lot at
    /// the floor price brings in if that is larger.
    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = name;
        d.symbol = symbol;
        d.quoteToken = quoteToken;
        // In 18-decimal fixed point, whatever the quote token's own decimals are.
        uint256 scale = 10 ** (18 - IERC20Metadata(address(asset)).decimals());
        d.targetRaise = Math.max(minRaise, uint256(LOTS) * _floorPrice) * _quoteRate() * scale;
        d.poolTokenRatio = 5e17; // at most: the pool gets as many tokens as the sealed round sold
        d.titleZh = unicode"密封竞价发射";
        d.titleEn = "Sealed-bid launch";
        d.summaryZh = quoteToken == address(0)
            ? unicode"出价金额和限价全程加密。结束后所有中标者同一价格，募到的 BNB 全部进入流动池，按该价格开盘。最多 50% 的供应量进池。"
            : unicode"出价金额和限价全程加密。结束后所有中标者同一价格，募到的计价代币全部进入流动池，按该价格开盘。最多 50% 的供应量进池。";
        d.summaryEn = "Bid price and size stay encrypted. Every winner pays one price, and the whole raise opens the pool at that price. At most 50% of the supply goes into the pool.";
    }

    /// @dev `asset` units per confidential pay token base unit.
    function _quoteRate() private view returns (uint256) {
        return IERC7984ERC20Wrapper(address(sale.config().payToken)).rate();
    }

    function _params(
        bytes32 salt,
        uint256 quote,
        uint256 poolToken
    ) private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        // Twice the sale: one half for voucher holders, at most the other half for the pool.
        p.totalSupply = 2 * uint256(LOTS) * tokensPerLot * 1e18;
        p.salt = salt;
        p.quoteToken = quoteToken;
        p.poolQuote = quote;
        p.poolToken = poolToken;
        p.buyTaxRate = TAX_BPS;
        p.sellTaxRate = TAX_BPS;
        p.taxDuration = TAX_DURATION;
        p.antiFarmerDuration = ANTI_FARMER_DURATION;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: 10_000, configData: ""});
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }
}
