// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title SottoSale - a sealed-bid, uniform-price token sale
/// @notice Bidders submit an encrypted limit price (a rung of a public price ladder) and an encrypted
/// budget. The contract accumulates the demand curve under encryption and, after the deadline, reveals
/// only three numbers: the clearing rung, the demand at or above it, and the demand strictly above it.
/// Those three numbers are a certificate: anyone can check that the price is the highest one at which
/// the whole supply sells. Every other bid, and every other point of the curve, stays encrypted.
///
/// @dev Units
///  - pay token amounts ("budget", "spend", prices) are in base units of the confidential pay token;
///  - `lotUnits` is in base units of the confidential wrapper of the token being sold;
///  - a ladder price is "pay token base units per lot".
/// Each sale is its own minimal-proxy clone, so a bug or shortfall in one sale cannot touch another.
contract SottoSale is Initializable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Phase {
        Bidding, // accepting sealed bids (or waiting for `opensAt`)
        Clearing, // the certificate handles are public, waiting for their signed cleartexts
        Settled, // price fixed, bids can be claimed
        Failed // nothing sold: every bid is refunded in full
    }

    struct Config {
        address issuer;
        IERC7984 payToken;
        IERC7984ERC20Wrapper saleToken;
        uint64 lots;
        uint64 lotUnits;
        uint64 minRaise;
        uint48 opensAt;
        uint48 closesAt;
    }

    struct Bid {
        address bidder;
        bool claimed;
        euint8 rung;
        euint64 budget;
        euint64 spend;
        euint64 tokens;
    }

    struct Certificate {
        uint8 rung; // clearing rung k*
        uint64 price; // ladder[k*]
        uint64 demandAt; // budgets of every bid at rung >= k*
        uint64 demandAbove; // budgets of every bid at rung > k*
        uint64 raised; // what the issuer is owed before the rounding reserve
        uint64 soldUnits; // wrapper units set aside for bidders
    }

    uint256 public constant MIN_RUNGS = 2;
    uint256 public constant MAX_RUNGS = 16;
    /// @notice If a sale is not settled this long after closing, anyone can void it and refund everybody.
    uint48 public constant SETTLE_GRACE = 7 days;

    Config private _config;
    Phase public phase;
    uint32 public claimedCount;
    uint64[] private _ladder;
    euint64[] private _demand; // _demand[k] = encrypted sum of budgets at rung >= k
    Bid[] private _bids;
    mapping(address bidder => uint256[]) private _bidsOf;

    euint8 private _clearingRung;
    euint64 private _demandAt;
    euint64 private _demandAbove;
    Certificate private _certificate;

    event SaleOpened(address indexed issuer, address indexed saleToken, uint64 lots, uint64 lotUnits, uint64[] ladder);
    event BidSealed(uint256 indexed bidId, address indexed bidder);
    event ClearingRequested(bytes32 rung, bytes32 demandAt, bytes32 demandAbove);
    event Settled(uint8 rung, uint64 price, uint64 demandAt, uint64 demandAbove, uint64 raised, uint64 soldUnits);
    event Voided(uint64 demandAtReserve);
    event Claimed(uint256 indexed bidId, address indexed bidder);
    event ViewGranted(uint256 indexed bidId, address indexed viewer);

    error InvalidConfig();
    error WrongPhase(Phase current);
    error NotOpen();
    error NotClosed();
    error TooEarly();
    error AlreadyClaimed();
    error NotBidder();
    error CertificateInvalid();
    error ClaimsPending();

    constructor() {
        _disableInitializers();
    }

    /// @notice Set up the sale. The factory must already have moved the full supply of the underlying
    /// ERC-20 here, which keeps the supply side public and checkable.
    function initialize(Config calldata config_, uint64[] calldata ladder_) external initializer {
        FHE.setCoprocessor(ZamaConfig.getCoprocessorConfig());

        uint256 n = ladder_.length;
        if (n < MIN_RUNGS || n > MAX_RUNGS) revert InvalidConfig();
        if (config_.issuer == address(0) || config_.lots == 0 || config_.lotUnits == 0) revert InvalidConfig();
        if (config_.closesAt <= block.timestamp || config_.closesAt <= config_.opensAt) revert InvalidConfig();
        for (uint256 k; k < n; ++k) {
            if (ladder_[k] == 0 || (k > 0 && ladder_[k] <= ladder_[k - 1])) revert InvalidConfig();
        }
        // Every target raise and the whole supply must fit in the 64-bit confidential amounts.
        if (uint256(config_.lots) * ladder_[n - 1] > type(uint64).max) revert InvalidConfig();
        uint256 supplyUnits = uint256(config_.lots) * config_.lotUnits;
        if (supplyUnits > type(uint64).max) revert InvalidConfig();
        if (config_.minRaise > config_.lots * ladder_[n - 1]) revert InvalidConfig(); // could never succeed

        _config = config_;
        _ladder = ladder_;
        for (uint256 k; k < n; ++k) _demand.push(euint64.wrap(0));

        IERC20 underlying = IERC20(config_.saleToken.underlying());
        if (underlying.balanceOf(address(this)) < supplyUnits * config_.saleToken.rate()) revert InvalidConfig();

        emit SaleOpened(config_.issuer, address(config_.saleToken), config_.lots, config_.lotUnits, ladder_);
    }

    // ---------------------------------------------------------------------------------------------
    // Bidding
    // ---------------------------------------------------------------------------------------------

    /// @notice Place a sealed bid: "spend up to `budget`, as long as the price is at most ladder[rung]".
    /// Both values must be encrypted for this contract and the caller, under one input proof. The caller must
    /// first make this contract an operator on the pay token.
    /// @dev Nothing here can revert on an encrypted condition. A budget the bidder cannot pay is
    /// recorded as zero, and a rung past the end of the ladder is clamped to the top rung.
    function bid(
        externalEuint8 encRung,
        externalEuint64 encBudget,
        bytes calldata inputProof
    ) external nonReentrant returns (uint256 bidId) {
        if (phase != Phase.Bidding) revert WrongPhase(phase);
        if (block.timestamp < _config.opensAt || block.timestamp >= _config.closesAt) revert NotOpen();

        uint256 n = _ladder.length;
        euint8 rung = FHE.min(FHE.fromExternal(encRung, inputProof), uint8(n - 1));
        euint64 requested = FHE.fromExternal(encBudget, inputProof);

        // Credit what actually moved, never what was asked for.
        FHE.allowTransient(requested, address(_config.payToken));
        euint64 budget = _config.payToken.confidentialTransferFrom(msg.sender, address(this), requested);

        euint64 zero = FHE.asEuint64(0);
        _demand[0] = FHE.allowThis(FHE.add(_demand[0], budget));
        for (uint256 k = 1; k < n; ++k) {
            euint64 counted = FHE.select(FHE.ge(rung, uint8(k)), budget, zero);
            _demand[k] = FHE.allowThis(FHE.add(_demand[k], counted));
        }

        FHE.allowThis(rung);
        FHE.allow(rung, msg.sender);
        FHE.allowThis(budget);
        FHE.allow(budget, msg.sender);

        bidId = _bids.length;
        Bid storage b = _bids.push();
        b.bidder = msg.sender;
        b.rung = rung;
        b.budget = budget;
        _bidsOf[msg.sender].push(bidId);
        emit BidSealed(bidId, msg.sender);
    }

    // ---------------------------------------------------------------------------------------------
    // Clearing
    // ---------------------------------------------------------------------------------------------

    /// @notice After the deadline, find the clearing rung under encryption and open the three
    /// certificate values to public decryption. Callable by anyone.
    function close() external nonReentrant {
        if (phase != Phase.Bidding) revert WrongPhase(phase);
        if (block.timestamp < _config.closesAt) revert NotClosed();
        if (_bids.length == 0) {
            _void(0);
            return;
        }

        // `covered(k)` = demand at price k buys every lot. Demand falls and the target rises with k, so
        // covered() flips from true to false at most once, and the last true rung is the clearing price.
        uint256 n = _ladder.length;
        euint64 zero = FHE.asEuint64(0);
        euint8 rung = FHE.asEuint8(0);
        euint64 at = _demand[0];
        euint64 above = zero;
        for (uint256 k; k < n; ++k) {
            ebool covered = FHE.ge(_demand[k], _target(k));
            above = FHE.select(covered, k + 1 < n ? _demand[k + 1] : zero, above);
            if (k > 0) {
                rung = FHE.select(covered, FHE.asEuint8(uint8(k)), rung);
                at = FHE.select(covered, _demand[k], at);
            }
        }

        phase = Phase.Clearing;
        _clearingRung = FHE.makePubliclyDecryptable(FHE.allowThis(rung));
        _demandAt = FHE.makePubliclyDecryptable(FHE.allowThis(at));
        _demandAbove = FHE.makePubliclyDecryptable(FHE.allowThis(above));
        emit ClearingRequested(FHE.toBytes32(rung), FHE.toBytes32(at), FHE.toBytes32(above));
    }

    /// @notice Submit the cleartexts of the three certificate values with the KMS signatures.
    /// Callable by anyone: the proof, not the caller, is what is trusted.
    function finalize(uint8 rung, uint64 demandAt, uint64 demandAbove, bytes calldata proof) external nonReentrant {
        if (phase != Phase.Clearing) revert WrongPhase(phase);
        bytes32[] memory handles = new bytes32[](3);
        handles[0] = FHE.toBytes32(_clearingRung);
        handles[1] = FHE.toBytes32(_demandAt);
        handles[2] = FHE.toBytes32(_demandAbove);
        FHE.checkSignatures(handles, abi.encode(rung, demandAt, demandAbove), proof);

        uint64 target = _target(rung);
        bool covered = demandAt >= target;
        // Restate the pricing rule in the clear, so the settlement itself is the audit.
        if (covered) {
            if (demandAbove > demandAt) revert CertificateInvalid();
            if (uint256(rung) + 1 < _ladder.length && demandAbove >= _target(rung + 1)) revert CertificateInvalid();
        } else if (rung != 0 || demandAbove != 0) {
            revert CertificateInvalid();
        }

        uint64 raised = covered ? target : demandAt;
        if (raised == 0 || raised < _config.minRaise) {
            _void(demandAt);
            return;
        }

        uint64 price = _ladder[rung];
        uint64 supplyUnits = _config.lots * _config.lotUnits;
        uint64 soldUnits = covered ? supplyUnits : uint64(Math.mulDiv(raised, _config.lotUnits, price));
        _certificate = Certificate(rung, price, demandAt, demandAbove, raised, soldUnits);
        phase = Phase.Settled;
        emit Settled(rung, price, demandAt, demandAbove, raised, soldUnits);

        // Wrap exactly what was sold into the confidential token; hand the rest back in the clear.
        uint256 rate = _config.saleToken.rate();
        IERC20 underlying = IERC20(_config.saleToken.underlying());
        if (soldUnits > 0) {
            underlying.forceApprove(address(_config.saleToken), soldUnits * rate);
            _config.saleToken.wrap(address(this), soldUnits * rate);
        }
        uint256 unsold = underlying.balanceOf(address(this));
        if (unsold > 0) underlying.safeTransfer(_config.issuer, unsold);

        // Each rationed spend rounds down by less than one unit, so keep one unit per bid in reserve.
        // Without it the last refund could exceed the balance and silently move zero.
        uint64 reserve = covered ? uint64(Math.min(_bids.length, raised)) : 0;
        _pay(_config.payToken, _config.issuer, FHE.asEuint64(raised - reserve));
    }

    /// @notice Void a sale that could not be settled in time, so budgets are never stuck.
    function voidStale() external nonReentrant {
        if (phase != Phase.Bidding && phase != Phase.Clearing) revert WrongPhase(phase);
        if (block.timestamp < uint256(_config.closesAt) + SETTLE_GRACE) revert TooEarly();
        _void(0);
    }

    // ---------------------------------------------------------------------------------------------
    // Claims
    // ---------------------------------------------------------------------------------------------

    /// @notice Pay out one bid: an encrypted token amount and an encrypted refund. Callable by anyone,
    /// always to the bidder. Winners and losers run the same code and receive the same two transfers,
    /// so a claim does not reveal whether the bid won.
    function claim(uint256 bidId) external nonReentrant {
        if (phase != Phase.Settled && phase != Phase.Failed) revert WrongPhase(phase);
        Bid storage b = _bids[bidId];
        if (b.claimed) revert AlreadyClaimed();
        b.claimed = true;
        ++claimedCount;
        address bidder = b.bidder;
        emit Claimed(bidId, bidder);

        if (phase == Phase.Failed) {
            _pay(_config.payToken, bidder, b.budget);
            return;
        }

        Certificate memory c = _certificate;
        euint64 spend = _spendOf(b.rung, b.budget, c);
        euint64 tokens = FHE.mulDiv(spend, _config.lotUnits, c.price);
        b.spend = FHE.allow(FHE.allowThis(spend), bidder);
        b.tokens = FHE.allow(FHE.allowThis(tokens), bidder);

        _pay(_config.payToken, bidder, FHE.sub(b.budget, spend));
        _pay(IERC7984(address(_config.saleToken)), bidder, tokens);
    }

    /// @notice Once every bid is claimed, send the rounding remainder to the issuer.
    function sweepDust() external nonReentrant {
        if (phase != Phase.Settled) revert WrongPhase(phase);
        if (claimedCount != _bids.length) revert ClaimsPending();
        IERC7984 sale = IERC7984(address(_config.saleToken));
        _pay(_config.payToken, _config.issuer, _config.payToken.confidentialBalanceOf(address(this)));
        _pay(sale, _config.issuer, sale.confidentialBalanceOf(address(this)));
    }

    /// @notice After a failed sale, return the whole supply to the issuer. Callable by anyone.
    function reclaimSupply() external nonReentrant {
        if (phase != Phase.Failed) revert WrongPhase(phase);
        IERC20 underlying = IERC20(_config.saleToken.underlying());
        underlying.safeTransfer(_config.issuer, underlying.balanceOf(address(this)));
    }

    /// @notice Let `viewer` (an auditor, a tax adviser) decrypt one of your bids. This cannot be undone.
    function grantView(uint256 bidId, address viewer) external {
        Bid storage b = _bids[bidId];
        if (b.bidder != msg.sender) revert NotBidder();
        FHE.allow(b.rung, viewer);
        FHE.allow(b.budget, viewer);
        if (FHE.isInitialized(b.spend)) {
            FHE.allow(b.spend, viewer);
            FHE.allow(b.tokens, viewer);
        }
        emit ViewGranted(bidId, viewer);
    }

    // ---------------------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------------------

    function config() external view returns (Config memory) {
        return _config;
    }

    function ladder() external view returns (uint64[] memory) {
        return _ladder;
    }

    function certificate() external view returns (Certificate memory) {
        return _certificate;
    }

    /// @notice Handles of the three public certificate values, for independent decryption.
    function certificateHandles() external view returns (bytes32 rung, bytes32 demandAt, bytes32 demandAbove) {
        return (FHE.toBytes32(_clearingRung), FHE.toBytes32(_demandAt), FHE.toBytes32(_demandAbove));
    }

    /// @notice Handles of the encrypted demand curve. Nobody is granted access to decrypt these.
    function demandHandles() external view returns (euint64[] memory) {
        return _demand;
    }

    function bidCount() external view returns (uint256) {
        return _bids.length;
    }

    function getBid(uint256 bidId) external view returns (Bid memory) {
        return _bids[bidId];
    }

    function bidsOf(address bidder) external view returns (uint256[] memory) {
        return _bidsOf[bidder];
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev Raise needed to sell every lot at rung k. Fits in 64 bits by construction.
    function _target(uint256 k) private view returns (uint64) {
        return _config.lots * _ladder[k];
    }

    /// @dev Allocation rule, all at the one clearing price:
    ///  - demand never covered the supply: everyone is filled in full;
    ///  - bids above the clearing rung alone cover it: they share it pro rata, the clearing rung gets 0;
    ///  - otherwise: bids above are filled in full, the clearing rung shares what is left pro rata.
    function _spendOf(euint8 rung, euint64 budget, Certificate memory c) private returns (euint64) {
        if (c.demandAt == c.raised) return _fullOrNone(rung, budget, c);
        euint64 zero = FHE.asEuint64(0);
        ebool isAbove = FHE.gt(rung, c.rung);
        if (c.demandAbove >= c.raised) {
            return FHE.select(isAbove, FHE.mulDiv(budget, c.raised, c.demandAbove), zero);
        }
        euint64 share = FHE.mulDiv(budget, c.raised - c.demandAbove, c.demandAt - c.demandAbove);
        return FHE.select(isAbove, budget, FHE.select(FHE.eq(rung, c.rung), share, zero));
    }

    /// @dev Demand at the clearing rung matches the raise exactly, so nothing needs dividing.
    function _fullOrNone(euint8 rung, euint64 budget, Certificate memory c) private returns (euint64) {
        if (c.rung == 0) return budget;
        return FHE.select(FHE.ge(rung, c.rung), budget, FHE.asEuint64(0));
    }

    function _pay(IERC7984 token, address to, euint64 amount) private {
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(to, amount);
    }

    /// @dev Open full refunds. Deliberately does not touch the token on sale: a token that blocks transfers
    /// must not be able to block refunds. The issuer collects the supply with {reclaimSupply}.
    function _void(uint64 demandAtReserve) private {
        phase = Phase.Failed;
        emit Voided(demandAtReserve);
    }
}
