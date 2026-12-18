// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/interfaces/IERC20Metadata.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ConfidentialWrapper, ConfidentialWrapperFactory} from "./ConfidentialWrapper.sol";
import {LaunchToken} from "./LaunchToken.sol";
import {SottoSale} from "./SottoSale.sol";

/// @title SottoFactory - opens sealed-bid sales, one isolated clone each
/// @notice No owner, no fees, no upgrade path.
contract SottoFactory {
    using SafeERC20 for IERC20Metadata;

    struct Terms {
        uint64 lots;
        uint64 tokensPerLot; // whole tokens
        uint64 minRaise; // pay token base units
        uint48 opensAt; // 0 = now
        uint48 closesAt;
        uint64[] ladder; // pay token base units per lot, strictly increasing
        string metadata; // free text or URI; only emitted, never trusted
    }

    address public immutable saleImplementation;
    IERC7984 public immutable payToken;
    ConfidentialWrapperFactory public immutable wrappers;

    address[] private _sales;
    mapping(address sale => bool) public isSale;

    event SaleCreated(
        address indexed sale,
        address indexed issuer,
        address indexed token,
        address confidentialToken,
        string metadata
    );

    constructor(IERC7984 payToken_, ConfidentialWrapperFactory wrappers_) {
        payToken = payToken_;
        wrappers = wrappers_;
        saleImplementation = address(new SottoSale());
    }

    /// @notice Create a new fixed-supply token and sell `lots * tokensPerLot` of it. The rest of
    /// `totalSupply` (whole tokens) goes to the caller, in the open.
    function launch(
        string calldata name,
        string calldata symbol,
        uint256 totalSupply,
        Terms calldata terms
    ) external returns (SottoSale sale, LaunchToken token) {
        token = new LaunchToken(name, symbol, totalSupply * 1e18, address(this));
        uint256 forSale = uint256(terms.lots) * terms.tokensPerLot * 1e18;
        sale = SottoSale(Clones.clone(saleImplementation));
        IERC20Metadata t = IERC20Metadata(address(token));
        t.safeTransfer(address(sale), forSale);
        uint256 rest = t.balanceOf(address(this));
        if (rest > 0) t.safeTransfer(msg.sender, rest);
        _open(sale, t, terms);
    }

    /// @notice Sell an existing ERC-20. The caller must have approved this factory for the supply on sale.
    function sellExisting(IERC20Metadata token, Terms calldata terms) external returns (SottoSale sale) {
        uint256 forSale = uint256(terms.lots) * terms.tokensPerLot * 10 ** token.decimals();
        sale = SottoSale(Clones.clone(saleImplementation));
        token.safeTransferFrom(msg.sender, address(sale), forSale);
        _open(sale, token, terms);
    }

    function saleCount() external view returns (uint256) {
        return _sales.length;
    }

    /// @notice Sales newest first, for list pages.
    function latestSales(uint256 offset, uint256 limit) external view returns (address[] memory page) {
        uint256 n = _sales.length;
        if (offset >= n) return page;
        uint256 size = n - offset < limit ? n - offset : limit;
        page = new address[](size);
        for (uint256 i; i < size; ++i) page[i] = _sales[n - 1 - offset - i];
    }

    function _open(SottoSale sale, IERC20Metadata token, Terms calldata terms) private {
        ConfidentialWrapper wrapper = wrappers.getOrCreate(token);
        uint256 lotUnits = uint256(terms.tokensPerLot) * 10 ** wrapper.decimals();
        if (lotUnits > type(uint64).max) revert SottoSale.InvalidConfig();
        _sales.push(address(sale));
        isSale[address(sale)] = true;
        emit SaleCreated(address(sale), msg.sender, address(token), address(wrapper), terms.metadata);
        sale.initialize(
            SottoSale.Config({
                issuer: msg.sender,
                payToken: payToken,
                saleToken: IERC7984ERC20Wrapper(address(wrapper)),
                lots: terms.lots,
                lotUnits: uint64(lotUnits),
                minRaise: terms.minRaise,
                opensAt: terms.opensAt == 0 ? uint48(block.timestamp) : terms.opensAt,
                closesAt: terms.closesAt
            }),
            terms.ladder
        );
    }
}
