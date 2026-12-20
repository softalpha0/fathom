// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {FathomVault} from "./FathomVault.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";

/// @title FathomMarket
/// @notice One market (base / quote) with sealed batches matched at the public reference price (mode A).
/// Order size and limit are encrypted. Side, trader and timing are public (MVP).
/// @dev Prices are whole dollars on a ladder of `numTicks` ticks, `tickSize` apart, starting at `basePrice`
/// (MVP limitation: whole-dollar ticks, no cents). Base and quote both have 6 decimals on the encrypted side, so
/// a fill of `f` base units at price `p` costs `f * p` quote units with no division.
/// This contract has no owner and no admin key. Nobody but the trader (and auditors the trader names in the
/// vault) is ever allowed on an order's handles.
contract FathomMarket is ZamaBscConfig {
    /// @dev Day 1: a full 6 + 6 settlement used 16.3M of the 20M HCU per-transaction limit (docs/GAS.md), and the
    /// cap also stops anyone filling one side with dust so the batch can never settle.
    uint256 public constant MAX_ORDERS_PER_SIDE = 6;
    uint256 public constant BATCH_SECONDS = 5 minutes;
    /// @dev 0.001 base token. Smaller orders get effective size 0 (anti-probing), without a revert.
    uint64 public constant MIN_SIZE = 1_000;
    /// @dev The testnet BNB/USD feed went up to 3,631 s between updates over 60 rounds read on 20 Dec 2026
    /// (docs/GAS.md), so 1 hour would sometimes block settlement.
    uint256 public constant MAX_PRICE_AGE = 2 hours;

    struct Order {
        address trader;
        uint64 batchId;
        bool isBuy;
        bool cancelled;
        euint64 size; // effective size in base units
        euint8 limit; // tick index; a buy above the top tick or a sell below 0 is simply always eligible
        euint64 locked; // buy: quote units, sell: base units
        euint64 fill; // base units, written at settlement
    }

    struct Batch {
        bool settled;
        uint64 price;
        uint256[] buys;
        uint256[] sells;
    }

    FathomVault public immutable vault;
    address public immutable base;
    address public immutable quote;
    AggregatorV3Interface public immutable feed;
    uint64 public immutable basePrice; // price of tick 0
    uint64 public immutable tickSize;
    uint8 public immutable numTicks;
    uint64 public immutable maxPrice; // price of the top tick; buys lock funds at this price
    /// @dev Largest order size. Overflow bound: every encrypted product here is `size * price` with
    /// size <= maxSize = floor((2^64 - 1) / maxPrice) and price <= maxPrice, so the product is at most
    /// maxSize * maxPrice <= 2^64 - 1 and euint64 never wraps. Sums cannot overflow either: buy and sell
    /// volumes are sums of locked funds, which are vault balances, which are bounded by the token's
    /// euint64 total supply.
    uint64 public immutable maxSize;
    uint64 public immutable startedAt;
    uint256 private immutable _feedScale;

    Order[] private _orders;
    mapping(uint64 batchId => Batch) private _batches;

    event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader, bool isBuy);
    event OrderCancelled(uint256 indexed orderId, uint64 indexed batchId, address indexed trader);
    event BatchSettled(uint64 indexed batchId, uint64 price, uint256 buys, uint256 sells);

    error BadLadder();
    error SideFull(uint64 batchId, bool isBuy);
    error BatchStillOpen(uint64 batchId);
    error BatchAlreadySettled(uint64 batchId);
    error NotTrader(uint256 orderId);
    error AlreadyCancelled(uint256 orderId);
    error StalePrice(uint256 updatedAt);
    error PriceOutsideLadder(int256 answer);

    constructor(
        FathomVault vault_,
        address base_,
        address quote_,
        AggregatorV3Interface feed_,
        uint64 basePrice_,
        uint64 tickSize_,
        uint8 numTicks_
    ) {
        require(basePrice_ > 0 && tickSize_ > 0 && numTicks_ >= 2, BadLadder());
        vault = vault_;
        base = base_;
        quote = quote_;
        feed = feed_;
        basePrice = basePrice_;
        tickSize = tickSize_;
        numTicks = numTicks_;
        maxPrice = basePrice_ + uint64(numTicks_ - 1) * tickSize_;
        maxSize = type(uint64).max / maxPrice;
        startedAt = uint64(block.timestamp);
        _feedScale = 10 ** feed_.decimals();
    }

    // --------------------------------------------------------------- orders

    /// @notice Places an order in the current batch. `size` is in base units, `limitTick` is a ladder index.
    /// The size is clamped to `maxSize`, capped by what the trader's free vault balance can pay for, and set to 0
    /// below `MIN_SIZE`. None of these reverts, so a failed check reveals nothing.
    function placeOrder(
        bool isBuy,
        externalEuint64 size,
        externalEuint8 limitTick,
        bytes calldata inputProof
    ) external returns (uint256 orderId) {
        uint64 batchId = currentBatch();
        Batch storage batch = _batches[batchId];
        uint256[] storage side = isBuy ? batch.buys : batch.sells;
        require(side.length < MAX_ORDERS_PER_SIDE, SideFull(batchId, isBuy));

        euint64 requested = FHE.fromExternal(size, inputProof);
        euint8 limit_ = FHE.fromExternal(limitTick, inputProof);
        orderId = _store(isBuy, batchId, requested, limit_);
        side.push(orderId);
        emit OrderPlaced(orderId, batchId, msg.sender, isBuy);
    }

    /// @notice Cancels an order and unlocks its funds, any time before its batch settles. Settlement skips
    /// cancelled orders and a settled batch refuses cancels, so a cancel and a fill never both happen.
    function cancelOrder(uint256 orderId) external {
        Order storage o = _orders[orderId];
        require(o.trader == msg.sender, NotTrader(orderId));
        require(!o.cancelled, AlreadyCancelled(orderId));
        require(!_batches[o.batchId].settled, BatchAlreadySettled(o.batchId));
        o.cancelled = true;
        _creditVault(o.trader, o.isBuy ? quote : base, o.locked);
        emit OrderCancelled(orderId, o.batchId, msg.sender);
    }

    // ----------------------------------------------------------- settlement

    /// @notice Settles a closed batch at the reference price. Anyone can call it; it runs once per batch.
    function settle(uint64 batchId) external {
        require(batchId < currentBatch(), BatchStillOpen(batchId));
        Batch storage batch = _batches[batchId];
        require(!batch.settled, BatchAlreadySettled(batchId));
        batch.settled = true;

        (uint8 priceTick, uint64 price) = referenceTick();
        batch.price = price;

        uint256[] memory buys = _active(batch.buys);
        uint256[] memory sells = _active(batch.sells);
        if (buys.length > 0 && sells.length > 0) {
            (euint64[] memory eligibleBuys, euint64 buyVolume) = _eligible(buys, priceTick, true);
            (euint64[] memory eligibleSells, euint64 sellVolume) = _eligible(sells, priceTick, false);
            euint64 volume = FHE.min(buyVolume, sellVolume);
            _fill(buys, eligibleBuys, volume, price);
            _fill(sells, eligibleSells, volume, price);
        } else {
            // Nothing can match: every order gets a zero fill and its funds back.
            _fill(buys, new euint64[](buys.length), FHE.asEuint64(0), price);
            _fill(sells, new euint64[](sells.length), FHE.asEuint64(0), price);
        }
        emit BatchSettled(batchId, price, buys.length, sells.length);
    }

    /// @notice The feed price rounded to the nearest tick, and that tick's index. Reverts on a stale price or a
    /// price outside the ladder; both are public values, so the revert leaks nothing.
    function referenceTick() public view returns (uint8 tick, uint64 price) {
        (, int256 answer, , uint256 updatedAt, ) = feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt <= MAX_PRICE_AGE, StalePrice(updatedAt));
        uint256 low = uint256(basePrice) * _feedScale;
        uint256 high = uint256(maxPrice) * _feedScale;
        require(uint256(answer) >= low && uint256(answer) <= high, PriceOutsideLadder(answer));
        uint256 step = uint256(tickSize) * _feedScale;
        tick = uint8((uint256(answer) - low + step / 2) / step);
        price = basePrice + uint64(tick) * tickSize;
    }

    // ---------------------------------------------------------------- views

    function currentBatch() public view returns (uint64) {
        return uint64((block.timestamp - startedAt) / BATCH_SECONDS);
    }

    function batchClosesAt(uint64 batchId) external view returns (uint256) {
        return startedAt + uint256(batchId + 1) * BATCH_SECONDS;
    }

    function batchInfo(
        uint64 batchId
    ) external view returns (bool settled, uint64 price, uint256[] memory buys, uint256[] memory sells) {
        Batch storage b = _batches[batchId];
        return (b.settled, b.price, b.buys, b.sells);
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function orderInfo(
        uint256 orderId
    ) external view returns (address trader, uint64 batchId, bool isBuy, bool cancelled) {
        Order storage o = _orders[orderId];
        return (o.trader, o.batchId, o.isBuy, o.cancelled);
    }

    /// @notice Encrypted handles of an order. Only the trader (and, for fills, their auditors) can decrypt them.
    function orderHandles(
        uint256 orderId
    ) external view returns (euint64 size, euint8 limit, euint64 locked, euint64 fill) {
        Order storage o = _orders[orderId];
        return (o.size, o.limit, o.locked, o.fill);
    }

    // ------------------------------------------------------------- internal

    function _store(bool isBuy, uint64 batchId, euint64 requested, euint8 limit_) internal returns (uint256 id) {
        (euint64 locked, euint64 effective) = _lock(isBuy, requested);
        id = _orders.length;
        _orders.push(Order(msg.sender, batchId, isBuy, false, effective, limit_, locked, euint64.wrap(0)));
        _own(effective);
        _own(limit_);
        _own(locked);
    }

    /// @dev Clamps the size, then locks funds from the trader's free vault balance. The vault clamps the lock to
    /// the balance, so there is no overdraft and no revert.
    function _lock(bool isBuy, euint64 requested) internal returns (euint64 locked, euint64 effective) {
        euint64 size = FHE.select(FHE.le(requested, maxSize), requested, FHE.asEuint64(maxSize));
        if (isBuy) {
            // The limit is encrypted, so a buy locks enough for the top tick; the rest is refunded at settlement.
            euint64 wanted = FHE.mul(size, maxPrice);
            FHE.allowTransient(wanted, address(vault));
            locked = vault.lock(msg.sender, quote, wanted);
            // What the lock pays for at the top tick. Division by a public value is allowed.
            effective = FHE.div(locked, maxPrice);
        } else {
            FHE.allowTransient(size, address(vault));
            locked = vault.lock(msg.sender, base, size);
            effective = locked;
        }
        effective = FHE.select(FHE.ge(effective, MIN_SIZE), effective, FHE.asEuint64(0));
    }

    function _active(uint256[] storage ids) internal view returns (uint256[] memory active) {
        uint256 n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) n++;
        active = new uint256[](n);
        n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) active[n++] = ids[i];
    }

    /// @dev A buy is eligible if its limit tick >= the price tick, a sell if it is <= the price tick.
    function _eligible(
        uint256[] memory ids,
        uint8 priceTick,
        bool isBuy
    ) internal returns (euint64[] memory eligible, euint64 total) {
        eligible = new euint64[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            Order storage o = _orders[ids[i]];
            ebool ok = isBuy ? FHE.ge(o.limit, priceTick) : FHE.le(o.limit, priceTick);
            eligible[i] = FHE.select(ok, o.size, FHE.asEuint64(0));
        }
        total = FHE.sum(eligible);
    }

    /// @dev Time priority: f_i = min(eligible_i, remaining), remaining -= f_i. An uninitialised `eligible[i]`
    /// means zero. Then the buyer gets f base and the rest of the lock back; the seller gets f * price quote
    /// and the rest of the lock back.
    function _fill(uint256[] memory ids, euint64[] memory eligible, euint64 remaining, uint64 price) internal {
        for (uint256 i = 0; i < ids.length; i++) {
            Order storage o = _orders[ids[i]];
            euint64 f = FHE.isInitialized(eligible[i]) ? FHE.min(eligible[i], remaining) : FHE.asEuint64(0);
            if (i + 1 < ids.length) remaining = FHE.sub(remaining, f);
            o.fill = f;
            _shareFill(f, o.trader);

            euint64 cost = FHE.mul(f, price);
            if (o.isBuy) {
                _creditVault(o.trader, base, f);
                _creditVault(o.trader, quote, FHE.sub(o.locked, cost));
            } else {
                _creditVault(o.trader, quote, cost);
                _creditVault(o.trader, base, FHE.sub(o.locked, f));
            }
        }
    }

    function _creditVault(address trader, address token, euint64 amount) internal {
        FHE.allowTransient(amount, address(vault));
        vault.credit(trader, token, amount);
    }

    /// @dev Order details: this contract and the trader only.
    function _own(euint64 value) internal {
        FHE.allowThis(value);
        FHE.allow(value, msg.sender);
    }

    function _own(euint8 value) internal {
        FHE.allowThis(value);
        FHE.allow(value, msg.sender);
    }

    /// @dev Fills: this contract, the trader and the trader's auditors.
    function _shareFill(euint64 fill, address trader) internal {
        FHE.allowThis(fill);
        FHE.allow(fill, trader);
        address[] memory auditors = vault.auditorsOf(trader);
        for (uint256 i = 0; i < auditors.length; i++) FHE.allow(fill, auditors[i]);
    }
}
