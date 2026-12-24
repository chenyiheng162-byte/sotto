// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {SottoFactory} from "../SottoFactory.sol";
import {IWrappedNative} from "../flap/SottoLauncher.sol";
import {SottoLauncherFactory} from "../flap/SottoLauncherFactory.sol";

/// @notice Test helper: the production factory with the Portal and Guardian injected, because Flap's
/// address book only knows chains 56 and 97.
contract SottoLauncherFactoryHarness is SottoLauncherFactory {
    address private immutable _testHub;
    address private immutable _testGuardian;

    constructor(
        SottoFactory sottoFactory_,
        IWrappedNative wbnb_,
        address hub_,
        address guardian_
    ) SottoLauncherFactory(sottoFactory_, wbnb_) {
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
