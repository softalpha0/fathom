// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {
    ERC7984ERC20Wrapper
} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {IERC20} from "@openzeppelin/contracts/interfaces/IERC20.sol";

/// @title MemeWrapper
/// @notice ERC-7984 wrapper for a token worth a tiny fraction of a cent. One encrypted unit stands for `rate()`
/// base units of the token, so that a fill of `f` units at a whole-number price `p` costs `f * p` quote units.
/// @dev Only `rate()` differs from OpenZeppelin's wrapper. `wrap` takes whole units only: the remainder of an
/// amount never leaves the holder's wallet.
contract MemeWrapper is ZamaBscConfig, ERC7984ERC20Wrapper {
    uint256 private immutable _unitRate;

    error ZeroRate();

    constructor(
        IERC20 underlying_,
        uint256 rate_,
        string memory name_,
        string memory symbol_
    ) ERC7984(name_, symbol_, "") ERC7984ERC20Wrapper(underlying_) {
        require(rate_ > 0, ZeroRate());
        _unitRate = rate_;
    }

    function rate() public view override returns (uint256) {
        return _unitRate;
    }
}
