// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SottoFactory} from "../SottoFactory.sol";
import {IWrappedNative} from "../flap/SottoLauncher.sol";
import {SottoQuoteLauncherFactory} from "../flap/SottoQuoteLauncherFactory.sol";

/// @notice Test helper: the quote-token factory with the Portal and Guardian injected.
contract SottoQuoteLauncherFactoryHarness is SottoQuoteLauncherFactory {
    address private immutable _testHub;
    address private immutable _testGuardian;

    constructor(
        SottoFactory sottoFactory_,
        IWrappedNative wbnb_,
        address hub_,
        address guardian_
    ) SottoQuoteLauncherFactory(sottoFactory_, wbnb_) {
        _testHub = hub_;
        _testGuardian = guardian_;
    }

    function _getHub() internal view override returns (address) {
        return _testHub;
    }

    function _getGuardian() internal view override returns (address) {
        return _testGuardian;
    }
}
