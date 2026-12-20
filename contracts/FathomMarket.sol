// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {FathomVault} from "./FathomVault.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";

/// @title FathomMarket
/// @notice One market (base / quote) with sealed batches matched at the public reference price (mode A).
/// Order size and limit are encrypted. Side, trader and timing are public.
/// @dev Prices are whole quote units per whole base unit. Both tokens use 6 decimals on the encrypted side,
/// so a fill of `f` base units costs `f * price` quote units with no division.
contract FathomMarket is ZamaBscConfig {
    /// @dev 6 + 6 orders fit one settlement transaction with headroom (docs/GAS.md).
    uint256 public constant MAX_ORDERS_PER_SIDE = 6;

    struct Order {
        address trader;
        uint64 batchId;
        bool isBuy;
        bool cancelled;
        euint64 size; // effective size, base units
        euint8 limit; // tick index on the price ladder
        euint64 locked; // buy: quote units, sell: base units
        euint64 fill; // base units, set at settlement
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
    uint64 public immutable ladderFloor; // price of tick 0
    uint64 public immutable tickSize;
    uint64 public immutable maxPrice; // price of tick 255, used to lock buy funds
    uint64 public immutable minSize; // base units
    uint64 public immutable batchSeconds;
    uint64 public immutable maxPriceAge;
    uint64 public immutable startedAt;
    uint256 private immutable _feedScale;

    Order[] private _orders;
    mapping(uint64 batchId => Batch) private _batches;

    event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader, bool isBuy);
    event OrderCancelled(uint256 indexed orderId, uint64 indexed batchId, address indexed trader);
    event BatchSettled(uint64 indexed batchId, uint64 price, uint256 buys, uint256 sells);

    error SideFull(uint64 batchId, bool isBuy);
    error BatchStillOpen(uint64 batchId);
    error BatchAlreadySettled(uint64 batchId);
    error BatchClosed(uint64 batchId);
    error NotTrader(uint256 orderId);
    error AlreadyCancelled(uint256 orderId);
    error StalePrice(uint256 updatedAt);
    error PriceOutsideLadder(uint256 price);

    constructor(
        FathomVault vault_,
        address base_,
        address quote_,
        AggregatorV3Interface feed_,
        uint64 ladderFloor_,
        uint64 tickSize_,
        uint64 minSize_,
        uint64 batchSeconds_,
        uint64 maxPriceAge_
    ) {
        vault = vault_;
        base = base_;
        quote = quote_;
        feed = feed_;
        ladderFloor = ladderFloor_;
        tickSize = tickSize_;
        maxPrice = ladderFloor_ + 255 * tickSize_;
        minSize = minSize_;
        batchSeconds = batchSeconds_;
        maxPriceAge = maxPriceAge_;
        startedAt = uint64(block.timestamp);
        _feedScale = 10 ** feed_.decimals();
    }

    // --------------------------------------------------------------- orders

    /// @notice Places an order in the current batch. `size` is in base units, `limit` is a tick index.
    /// The effective size is 0 below `minSize`, and is capped by what the trader's vault balance covers.
    /// Neither rule reverts, so a failed check reveals nothing.
    function placeOrder(
        bool isBuy,
        externalEuint64 size,
        externalEuint8 limit,
        bytes calldata inputProof
    ) external returns (uint256 orderId) {
        uint64 batchId = currentBatch();
        Batch storage batch = _batches[batchId];
        uint256[] storage side = isBuy ? batch.buys : batch.sells;
        require(side.length < MAX_ORDERS_PER_SIDE, SideFull(batchId, isBuy));

        euint64 requested = FHE.fromExternal(size, inputProof);
        euint8 limit_ = FHE.fromExternal(limit, inputProof);

        orderId = _store(isBuy, batchId, requested, limit_);
        side.push(orderId);
        emit OrderPlaced(orderId, batchId, msg.sender, isBuy);
    }

    /// @notice Cancels an order and returns its locked funds. Only while its batch is still open, so nobody
    /// can wait for the closing price and then back out. Settlement skips cancelled orders.
    function cancelOrder(uint256 orderId) external {
        Order storage o = _orders[orderId];
        require(o.trader == msg.sender, NotTrader(orderId));
        require(!o.cancelled, AlreadyCancelled(orderId));
        require(o.batchId == currentBatch(), BatchClosed(o.batchId));
        o.cancelled = true;
        _creditVault(o.trader, o.isBuy ? quote : base, o.locked);
        emit OrderCancelled(orderId, o.batchId, msg.sender);
    }

    // ----------------------------------------------------------- settlement

    /// @notice Settles a closed batch at the reference price. Anyone can call it, once per batch.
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
            // Nothing can match: every order gets its funds back and a zero fill.
            _fill(buys, new euint64[](buys.length), FHE.asEuint64(0), price);
            _fill(sells, new euint64[](sells.length), FHE.asEuint64(0), price);
        }
        emit BatchSettled(batchId, price, buys.length, sells.length);
    }

    /// @notice The reference price rounded down to the ladder, and its tick.
    function referenceTick() public view returns (uint8 tick, uint64 price) {
        (, int256 answer, , uint256 updatedAt, ) = feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt <= maxPriceAge, StalePrice(updatedAt));
        uint256 whole = uint256(answer) / _feedScale;
        require(whole >= ladderFloor && whole <= maxPrice, PriceOutsideLadder(whole));
        tick = uint8((whole - ladderFloor) / tickSize);
        price = ladderFloor + uint64(tick) * tickSize;
    }

    // ---------------------------------------------------------------- views

    function currentBatch() public view returns (uint64) {
        return uint64((block.timestamp - startedAt) / batchSeconds);
    }

    function batchClosesAt(uint64 batchId) external view returns (uint256) {
        return startedAt + uint256(batchId + 1) * batchSeconds;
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

    function _active(uint256[] storage ids) internal view returns (uint256[] memory active) {
        uint256 n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) n++;
        active = new uint256[](n);
        n = 0;
        for (uint256 i = 0; i < ids.length; i++) if (!_orders[ids[i]].cancelled) active[n++] = ids[i];
    }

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

    /// @dev Time priority: earlier orders fill first. `eligible[i]` may be uninitialised, meaning zero.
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

    function _store(bool isBuy, uint64 batchId, euint64 requested, euint8 limit_) internal returns (uint256 id) {
        (euint64 locked, euint64 effective) = _lock(isBuy, requested);
        id = _orders.length;
        _orders.push(Order(msg.sender, batchId, isBuy, false, effective, limit_, locked, euint64.wrap(0)));
        _own(effective);
        _own(limit_);
        _own(locked);
    }

    /// @dev Moves funds from the trader's vault balance into the order, capped by what the balance covers.
    function _lock(bool isBuy, euint64 requested) internal returns (euint64 locked, euint64 effective) {
        if (isBuy) {
            // The limit is encrypted, so lock for the top of the ladder and refund the rest at settlement.
            euint64 wanted = FHE.mul(requested, maxPrice);
            FHE.allowTransient(wanted, address(vault));
            locked = vault.reserve(msg.sender, quote, wanted);
            effective = FHE.div(locked, maxPrice);
        } else {
            FHE.allowTransient(requested, address(vault));
            locked = vault.reserve(msg.sender, base, requested);
            effective = locked;
        }
        effective = FHE.select(FHE.ge(effective, minSize), effective, FHE.asEuint64(0));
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
