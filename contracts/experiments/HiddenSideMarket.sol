// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEbool, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {AggregatorV3Interface} from "../interfaces/AggregatorV3Interface.sol";
import {FathomVault} from "../FathomVault.sol";

/// @title HiddenSideMarket
/// @notice A cost test, never deployed: FathomMarket's matching with an encrypted side. Every order locks an
/// encrypted amount of BOTH tokens, one of them zero, and settlement treats every order as a possible buy and a
/// possible sell. Same vault, same price rule, same time priority on each side.
contract HiddenSideMarket is ZamaBscConfig {
    uint256 public constant BATCH_SECONDS = 5 minutes;
    uint64 public constant MIN_SIZE = 1_000;
    uint256 public constant MAX_PRICE_AGE = 2 hours;
    uint64 public constant PRICE_CAP = 100_000;
    uint64 public constant MAX_SIZE = type(uint64).max / PRICE_CAP;

    struct Order {
        address trader;
        uint64 batchId;
        bool cancelled;
        ebool isBuy; // for the trader's own records; settlement does not need it
        euint8 limit;
        euint64 lockedQuote; // zero, encrypted, for a sell
        euint64 lockedBase; // zero, encrypted, for a buy
        euint64 buySize; // effective size as a buy, zero for a sell
        euint64 sellSize; // effective size as a sell, zero for a buy
        euint64 buyFill;
        euint64 sellFill;
    }

    struct Batch {
        bool filled; // fills are computed
        bool settled; // and the balances are updated
        uint64 price;
        uint64 basePrice;
        uint256[] orders; // one list: nothing says which are buys
    }

    FathomVault public immutable vault;
    address public immutable base;
    address public immutable quote;
    AggregatorV3Interface public immutable feed;
    uint64 public immutable tickSize;
    uint8 public immutable numTicks;
    uint256 public immutable maxOrders;
    uint64 public immutable startedAt;
    uint256 private immutable _feedScale;

    Order[] private _orders;
    mapping(uint64 batchId => Batch) private _batches;
    /// @dev One order per address per batch. One per side would tell the sides apart.
    mapping(uint64 batchId => mapping(address trader => bool)) public hasOrdered;

    event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader);
    event OrderCancelled(uint256 indexed orderId, uint64 indexed batchId, address indexed trader);
    event BatchSettled(uint64 indexed batchId, uint64 price, uint256 orders);

    error BatchFull(uint64 batchId);
    error OneOrder(uint64 batchId);
    error NotOpenOrder(uint256 orderId);
    error NotReady(uint64 batchId);
    error BadPrice(int256 answer);

    constructor(
        FathomVault vault_,
        address base_,
        address quote_,
        AggregatorV3Interface feed_,
        uint64 tickSize_,
        uint8 numTicks_,
        uint256 maxOrders_
    ) {
        (vault, base, quote, feed) = (vault_, base_, quote_, feed_);
        (tickSize, numTicks, maxOrders) = (tickSize_, numTicks_, maxOrders_);
        startedAt = uint64(block.timestamp);
        _feedScale = 10 ** feed_.decimals();
    }

    // --------------------------------------------------------------- orders

    function placeOrder(
        externalEbool isBuy,
        externalEuint64 size,
        externalEuint8 limitTick,
        bytes calldata inputProof
    ) external returns (uint256 orderId) {
        uint64 batchId = currentBatch();
        Batch storage batch = _batches[batchId];
        require(batch.orders.length < maxOrders, BatchFull(batchId));
        require(!hasOrdered[batchId][msg.sender], OneOrder(batchId));
        hasOrdered[batchId][msg.sender] = true;
        if (batch.basePrice == 0) batch.basePrice = _centredBase();
        uint64 top = _top(batch.basePrice);

        orderId = _orders.length;
        Order storage o = _orders.push();
        (o.trader, o.batchId) = (msg.sender, batchId);
        o.isBuy = FHE.fromExternal(isBuy, inputProof);
        o.limit = FHE.fromExternal(limitTick, inputProof);
        FHE.allowThis(o.isBuy);
        FHE.allow(o.isBuy, msg.sender);
        FHE.allowThis(o.limit);
        FHE.allow(o.limit, msg.sender);
        _lockBoth(o, FHE.fromExternal(size, inputProof), top);

        batch.orders.push(orderId);
        emit OrderPlaced(orderId, batchId, msg.sender);
    }

    /// @dev Always both locks, in the same order, whichever side is real.
    function _lockBoth(Order storage o, euint64 requested, uint64 top) internal {
        euint64 zero = FHE.asEuint64(0);
        euint64 size = FHE.select(FHE.le(requested, MAX_SIZE), requested, FHE.asEuint64(MAX_SIZE));
        euint64 wantedQuote = FHE.mul(FHE.select(o.isBuy, size, zero), top);
        euint64 wantedBase = FHE.select(o.isBuy, zero, size);
        FHE.allowTransient(wantedQuote, address(vault));
        FHE.allowTransient(wantedBase, address(vault));
        o.lockedQuote = vault.lock(msg.sender, quote, wantedQuote);
        o.lockedBase = vault.lock(msg.sender, base, wantedBase);
        o.buySize = _atLeastMin(FHE.div(o.lockedQuote, top), zero);
        o.sellSize = _atLeastMin(o.lockedBase, zero);
        _own(o.lockedQuote, msg.sender);
        _own(o.lockedBase, msg.sender);
        _own(o.buySize, msg.sender);
        _own(o.sellSize, msg.sender);
    }

    function _atLeastMin(euint64 size, euint64 zero) internal returns (euint64) {
        return FHE.select(FHE.ge(size, MIN_SIZE), size, zero);
    }

    /// @notice Gives back both locks.
    function cancelOrder(uint256 orderId) external {
        Order storage o = _orders[orderId];
        require(o.trader == msg.sender && !o.cancelled && !_batches[o.batchId].filled, NotOpenOrder(orderId));
        o.cancelled = true;
        _credit(o.trader, quote, o.lockedQuote);
        _credit(o.trader, base, o.lockedBase);
        emit OrderCancelled(orderId, o.batchId, msg.sender);
    }

    // ----------------------------------------------------------- settlement

    /// @notice The whole settlement in one transaction.
    function settle(uint64 batchId) external {
        settleFills(batchId);
        settleBalances(batchId);
    }

    /// @notice Step 1 of 2: the price and the fills.
    function settleFills(uint64 batchId) public {
        Batch storage batch = _batches[batchId];
        require(batchId < currentBatch() && !batch.filled && batch.basePrice != 0, NotReady(batchId));
        batch.filled = true;
        (uint8 tick, uint64 price) = _referenceTick(batch.basePrice);
        batch.price = price;

        uint256[] memory ids = _active(batch.orders);
        uint256 n = ids.length;
        if (n == 0) return;
        euint64[] memory buys = new euint64[](n);
        euint64[] memory sells = new euint64[](n);
        euint64 zero = FHE.asEuint64(0);
        for (uint256 i = 0; i < n; i++) {
            Order storage o = _orders[ids[i]];
            buys[i] = FHE.select(FHE.ge(o.limit, tick), o.buySize, zero);
            sells[i] = FHE.select(FHE.le(o.limit, tick), o.sellSize, zero);
        }
        euint64 leftToBuy = FHE.min(FHE.sum(buys), FHE.sum(sells));
        euint64 leftToSell = leftToBuy;
        for (uint256 i = 0; i < n; i++) {
            Order storage o = _orders[ids[i]];
            o.buyFill = FHE.min(buys[i], leftToBuy);
            o.sellFill = FHE.min(sells[i], leftToSell);
            if (i + 1 < n) {
                leftToBuy = FHE.sub(leftToBuy, o.buyFill);
                leftToSell = FHE.sub(leftToSell, o.sellFill);
            }
            _share(o.buyFill, o.trader);
            _share(o.sellFill, o.trader);
        }
    }

    /// @notice Step 2 of 2: both balances of every order.
    /// @dev A buyer gets fill base and the unspent quote; a seller gets fill * price quote and the unsold base. With
    /// net = buyFill - sellFill, both are: base = lockedBase + net, quote = lockedQuote - net * price. `net` wraps
    /// below zero for a sell, and so does the product; the two final sums are exact modulo 2^64 and in range. One
    /// multiplication serves both sides.
    function settleBalances(uint64 batchId) public {
        Batch storage batch = _batches[batchId];
        require(batch.filled && !batch.settled, NotReady(batchId));
        batch.settled = true;
        uint256[] memory ids = _active(batch.orders);
        for (uint256 i = 0; i < ids.length; i++) {
            Order storage o = _orders[ids[i]];
            euint64 net = FHE.sub(o.buyFill, o.sellFill);
            _credit(o.trader, base, FHE.add(o.lockedBase, net));
            _credit(o.trader, quote, FHE.sub(o.lockedQuote, FHE.mul(net, batch.price)));
        }
        emit BatchSettled(batchId, batch.price, ids.length);
    }

    // ---------------------------------------------------------------- views

    function currentBatch() public view returns (uint64) {
        return uint64((block.timestamp - startedAt) / BATCH_SECONDS);
    }

    function batchClosesAt(uint64 batchId) external view returns (uint256) {
        return startedAt + uint256(batchId + 1) * BATCH_SECONDS;
    }

    function batchInfo(uint64 batchId) external view returns (bool, bool, uint64, uint64, uint256[] memory) {
        Batch storage b = _batches[batchId];
        return (b.filled, b.settled, b.price, b.basePrice, b.orders);
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function order(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    // ------------------------------------------------------------- internal

    function _freshAnswer() internal view returns (uint256) {
        (, int256 answer, , uint256 updatedAt, ) = feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt <= MAX_PRICE_AGE, BadPrice(answer));
        return uint256(answer);
    }

    function _centredBase() internal view returns (uint64) {
        uint256 answer = _freshAnswer();
        uint256 step = uint256(tickSize) * _feedScale;
        uint256 centre = ((answer + step / 2) / step) * tickSize;
        uint256 below = uint256(numTicks / 2) * tickSize;
        require(
            centre > below && centre - below + uint256(numTicks - 1) * tickSize <= PRICE_CAP,
            BadPrice(int256(answer))
        );
        return uint64(centre - below);
    }

    function _referenceTick(uint64 base_) internal view returns (uint8 tick, uint64 price) {
        uint256 answer = _freshAnswer();
        uint256 low = uint256(base_) * _feedScale;
        require(answer >= low && answer <= uint256(_top(base_)) * _feedScale, BadPrice(int256(answer)));
        uint256 step = uint256(tickSize) * _feedScale;
        tick = uint8((answer - low + step / 2) / step);
        price = base_ + uint64(tick) * tickSize;
    }

    function _top(uint64 base_) internal view returns (uint64) {
        return base_ + uint64(numTicks - 1) * tickSize;
    }

    function _active(uint256[] storage ids) internal view returns (uint256[] memory active) {
        uint256 n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) n++;
        active = new uint256[](n);
        n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) active[n++] = ids[i];
    }

    function _credit(address trader, address token, euint64 amount) internal {
        FHE.allowTransient(amount, address(vault));
        vault.credit(trader, token, amount);
    }

    function _own(euint64 value, address trader) internal {
        FHE.allowThis(value);
        FHE.allow(value, trader);
    }

    /// @dev Both fills go to the trader and the trader's auditors: an auditor sees the side too.
    function _share(euint64 fill, address trader) internal {
        _own(fill, trader);
        address[] memory auditors = vault.auditorsOf(trader);
        for (uint256 i = 0; i < auditors.length; i++) FHE.allow(fill, auditors[i]);
    }
}
