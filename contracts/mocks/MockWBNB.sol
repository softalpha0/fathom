// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Testnet stand-in for WBNB with an open faucet. It has no value.
contract MockWBNB is ERC20 {
    constructor() ERC20("Wrapped BNB (Mock)", "WBNBMock") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
