// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// @notice The subset of a PancakeSwap V2 pair that Fathom reads.
interface IPancakePair {
    function token0() external view returns (address);

    function token1() external view returns (address);

    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);

    function price0CumulativeLast() external view returns (uint256);

    function price1CumulativeLast() external view returns (uint256);
}

interface IPancakeFactory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
}
