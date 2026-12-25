// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {AggregatorV3Interface} from "../interfaces/AggregatorV3Interface.sol";
import {IPancakePair} from "../interfaces/IPancakeV2.sol";
import {MemeWrapper} from "./MemeWrapper.sol";

/// @title MemePriceFeed
/// @notice Dollar price of 1,000,000 encrypted units of a graduated memecoin: the time-weighted average price
/// (TWAP) of its PancakeSwap V2 pool in BNB, times the Chainlink BNB/USD price.
/// @dev No owner and no setter. Anyone can call `update()`; a caller chooses only when, never a value.
/// - The average always ends at the current block. Its start is the newest observation that is at least
///   MIN_WINDOW old, so extra calls cannot shorten it below 30 minutes. If that observation is older than
///   MAX_WINDOW the feed reverts: it never averages across a long gap and never returns an old average.
/// - Calling `update()` at least every 30 minutes keeps a price available. After a longer gap the first call only
///   starts a new wait of 30 minutes, during which anyone can add observations.
/// - A pair adds to its cumulative price only when it is touched, so the time since then is added here, at the
///   current reserves. A trade in the current block has had no time yet and does not count.
/// - A price pushed for one second out of 30 minutes has a weight of 1/1800. The average is arithmetic, so an
///   extreme push for a short time still moves it: docs/FOURMEME.md gives the cost.
contract MemePriceFeed is AggregatorV3Interface {
    /// @dev WBNB on BSC testnet, OpenFour's `core.wrappedNative()` and the pool's other token.
    address public constant WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;
    uint256 public constant MIN_WINDOW = 30 minutes;
    uint256 public constant MAX_WINDOW = 60 minutes;
    uint256 public constant MIN_SPACING = 5 minutes;
    /// @dev The testnet BNB/USD feed was up to 3,631 s old over 60 rounds (docs/GAS.md).
    uint256 public constant MAX_FEED_AGE = 2 hours;
    /// @dev More than MAX_WINDOW / MIN_SPACING, so calling often cannot push out an observation still in use.
    uint256 private constant SLOTS = 16;
    uint256 private constant UNITS = 1_000_000;

    struct Observation {
        uint256 timestamp;
        uint256 cumulative; // BNB per token, UQ112x112 x seconds; wraps by design
    }

    MemeWrapper public immutable wrapper;
    IPancakePair public immutable pair;
    AggregatorV3Interface public immutable bnbUsd;
    bool public immutable tokenIsToken0;
    uint8 public immutable decimals;
    /// @dev Token base units in 1,000,000 encrypted units.
    uint256 private immutable _pricedAmount;

    Observation[SLOTS] private _observations;
    uint80 public observationCount;

    event ObservationRecorded(uint80 indexed index, uint256 timestamp, uint256 cumulative);

    error WrongPair();
    error EmptyPool();
    error NotEnoughHistory();
    error StaleBnbPrice(uint256 updatedAt);
    error PriceIsZero();

    constructor(MemeWrapper wrapper_, IPancakePair pair_, AggregatorV3Interface bnbUsd_) {
        address token = wrapper_.underlying();
        (address token0, address token1) = (pair_.token0(), pair_.token1());
        require((token0 == token && token1 == WBNB) || (token0 == WBNB && token1 == token), WrongPair());
        wrapper = wrapper_;
        pair = pair_;
        bnbUsd = bnbUsd_;
        tokenIsToken0 = token0 == token;
        decimals = bnbUsd_.decimals();
        _pricedAmount = wrapper_.rate() * UNITS;
        _record(_cumulativeNow(pair_, token0 == token));
    }

    /// @notice Records the pool's cumulative price. Does nothing within MIN_SPACING of the last observation.
    function update() external returns (bool recorded) {
        if (block.timestamp < lastObservationAt() + MIN_SPACING) return false;
        _record(_cumulativeNow(pair, tokenIsToken0));
        return true;
    }

    function lastObservationAt() public view returns (uint256) {
        return _observations[(observationCount - 1) % SLOTS].timestamp;
    }

    /// @notice The average pool price now, in BNB per token as UQ112x112, and when its window starts.
    function twap() public view returns (uint256 average, uint256 start) {
        uint256 kept = Math.min(observationCount, SLOTS);
        for (uint256 back = 1; back <= kept; back++) {
            Observation storage o = _observations[(observationCount - back) % SLOTS];
            uint256 age = block.timestamp - o.timestamp;
            if (age < MIN_WINDOW) continue;
            require(age <= MAX_WINDOW, NotEnoughHistory());
            uint256 nowCumulative = _cumulativeNow(pair, tokenIsToken0);
            // The pair's counter wraps at 2^256; the difference is right even across a wrap.
            unchecked {
                average = (nowCumulative - o.cumulative) / age;
            }
            return (average, o.timestamp);
        }
        revert NotEnoughHistory();
    }

    /// @notice Dollars per 1,000,000 encrypted units. `updatedAt` is the older of the last observation and the
    /// BNB/USD update. Reverts instead of guessing: too little history, an empty pool, a stale BNB price.
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        (, int256 bnb, , uint256 bnbUpdatedAt, ) = bnbUsd.latestRoundData();
        require(bnb > 0 && block.timestamp - bnbUpdatedAt <= MAX_FEED_AGE, StaleBnbPrice(bnbUpdatedAt));
        (uint256 average, uint256 start) = twap();
        uint256 inBnb = Math.mulDiv(average, _pricedAmount, 2 ** 112);
        uint256 answer = Math.mulDiv(inBnb, uint256(bnb), 1 ether);
        require(answer > 0, PriceIsZero());
        uint256 updatedAt = Math.min(lastObservationAt(), bnbUpdatedAt);
        return (observationCount, SafeCast.toInt256(answer), start, updatedAt, observationCount);
    }

    function _record(uint256 cumulative) private {
        _observations[observationCount % SLOTS] = Observation(block.timestamp, cumulative);
        emit ObservationRecorded(observationCount, block.timestamp, cumulative);
        observationCount++;
    }

    /// @dev The pair's cumulative price as if it had been touched in this block. The pair keeps its timestamp as a
    /// uint32, so the seconds since then are taken modulo 2^32, like the pair does.
    function _cumulativeNow(IPancakePair pair_, bool tokenFirst) private view returns (uint256 cumulative) {
        (uint112 reserve0, uint112 reserve1, uint32 last) = pair_.getReserves();
        require(reserve0 > 0 && reserve1 > 0, EmptyPool());
        cumulative = tokenFirst ? pair_.price0CumulativeLast() : pair_.price1CumulativeLast();
        (uint256 tokens, uint256 bnb) = tokenFirst ? (reserve0, reserve1) : (reserve1, reserve0);
        unchecked {
            uint32 elapsed = uint32(block.timestamp) - last;
            cumulative += ((bnb << 112) / tokens) * elapsed;
        }
    }
}
