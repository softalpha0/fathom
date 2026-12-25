// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AggregatorV3Interface} from "../interfaces/AggregatorV3Interface.sol";
import {IPancakeFactory, IPancakePair} from "../interfaces/IPancakeV2.sol";

/// @notice Test stand-in for a PancakeSwap V2 pair: reserves are set directly, and the cumulative prices follow the
/// real pair's rule (they grow only when the pair is touched, at the reserves from before the touch).
contract MockPancakePair is IPancakePair {
    address public token0;
    address public token1;
    uint256 public price0CumulativeLast;
    uint256 public price1CumulativeLast;
    uint112 private _reserve0;
    uint112 private _reserve1;
    uint32 private _last;

    constructor(address token0_, address token1_) {
        (token0, token1) = (token0_, token1_);
    }

    function getReserves() public view returns (uint112, uint112, uint32) {
        return (_reserve0, _reserve1, _last);
    }

    function trade(uint112 reserve0, uint112 reserve1) public {
        uint32 nowSeconds = uint32(block.timestamp % 2 ** 32);
        unchecked {
            uint32 elapsed = nowSeconds - _last;
            if (elapsed > 0 && _reserve0 != 0 && _reserve1 != 0) {
                price0CumulativeLast += ((uint256(_reserve1) << 112) / _reserve0) * elapsed;
                price1CumulativeLast += ((uint256(_reserve0) << 112) / _reserve1) * elapsed;
            }
        }
        (_reserve0, _reserve1, _last) = (reserve0, reserve1, nowSeconds);
    }

    function setCumulative(uint256 cumulative0, uint256 cumulative1) external {
        (price0CumulativeLast, price1CumulativeLast) = (cumulative0, cumulative1);
    }

    /// @notice A flash loan in one transaction: push the reserves, read the price, put the reserves back.
    function flash(
        AggregatorV3Interface feed,
        uint112 pushed0,
        uint112 pushed1
    ) external returns (int256 before, int256 during) {
        (, before, , , ) = feed.latestRoundData();
        (uint112 reserve0, uint112 reserve1, ) = getReserves();
        trade(pushed0, pushed1);
        (, during, , , ) = feed.latestRoundData();
        trade(reserve0, reserve1);
    }
}

contract MockPancakeFactory is IPancakeFactory {
    mapping(address => mapping(address => address)) public getPair;

    function setPair(address tokenA, address tokenB, address pair) external {
        getPair[tokenA][tokenB] = pair;
        getPair[tokenB][tokenA] = pair;
    }
}
