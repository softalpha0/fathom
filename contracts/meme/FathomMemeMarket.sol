// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

import {FathomVault} from "../FathomVault.sol";
import {IOpenFourCore, IOpenFourToken, IOpenFourVault} from "../interfaces/IOpenFour.sol";
import {IPancakeFactory} from "../interfaces/IPancakeV2.sol";
import {MemePriceFeed} from "./MemePriceFeed.sol";
import {MemeWrapper} from "./MemeWrapper.sol";

/// @title FathomMemeMarket
/// @notice FathomMarket for a memecoin that has graduated from OpenFour to PancakeSwap V2. Order size and limit are
/// encrypted. Side, trader and timing are public. Fills are encrypted for every trader except the wallet that
/// created the token: that wallet's fills become publicly decryptable at settlement.
/// @dev Based on FathomMarket.sol. What differs (docs/FOURMEME.md lists it):
/// - The constructor refuses a token that is not OpenFour's, has not graduated, or whose price comes from any pool
///   but its PancakeSwap V2 pair with WBNB. It reads the creator once.
/// - `_shareFill` makes the creator's fills public. A creator who trades from another wallet is not covered.
/// - Prices are whole dollars per 1,000,000 encrypted units. Each batch stores its own tick, about 1% of its
///   opening price and at least 1, so the ladder keeps working after a large rise or fall.
/// - Every order, not only a batch's first, needs a fresh price.
/// - `MIN_SIZE`, `PRICE_CAP` and the number of ticks.
/// Base and quote amounts are whole encrypted units, so a fill of `f` base units at price `p` costs `f * p` quote
/// units with no division. This contract has no owner and no admin key.
contract FathomMemeMarket is ZamaBscConfig {
    /// @dev Day 1: a full 6 + 6 settlement used 16.3M of the 20M HCU per-transaction limit (docs/GAS.md), and the
    /// cap also stops anyone filling one side with dust so the batch can never settle.
    uint256 public constant MAX_ORDERS_PER_SIDE = 6;
    uint256 public constant BATCH_SECONDS = 5 minutes;
    /// @dev 10 units. Smaller orders get effective size 0 (anti-probing), without a revert.
    uint64 public constant MIN_SIZE = 10;
    /// @dev Ticks in every ladder, about 1% apart: 20 below the opening price and 20 above.
    uint8 public constant NUM_TICKS = 41;
    /// @dev The testnet BNB/USD feed went up to 3,631 s between updates over 60 rounds read on 20 Dec 2026
    /// (docs/GAS.md), so 1 hour would sometimes block settlement.
    uint256 public constant MAX_PRICE_AGE = 2 hours;
    /// @dev Highest price any ladder may reach, in whole dollars per 1,000,000 units. It bounds every encrypted product: see maxSize.
    uint64 public constant PRICE_CAP = 1_000_000;
    /// @dev Largest order size. Overflow bound: every encrypted product here is `size * price` with
    /// size <= MAX_SIZE = floor((2^64 - 1) / PRICE_CAP) and price <= PRICE_CAP (enforced when a ladder is set),
    /// so the product is at most MAX_SIZE * PRICE_CAP <= 2^64 - 1 and euint64 never wraps. Sums cannot overflow
    /// either: buy and sell volumes are sums of locked funds, which are vault balances, which are bounded by the
    /// token's euint64 total supply. MAX_SIZE is about 18 trillion units.
    uint64 public constant MAX_SIZE = type(uint64).max / PRICE_CAP;
    /// @dev PancakeSwap V2 factory on BSC testnet: docs/pages/contracts/v2/addresses.md in
    /// github.com/pancakeswap/pancake-developer.
    IPancakeFactory public constant FACTORY = IPancakeFactory(0x6725F303b657a9451d8BA641348b6761A6CC7a17);
    uint8 private constant MIGRATED = 3;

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
        uint64 basePrice; // price of tick 0; 0 until the first order
        uint64 tickSize; // fixed with basePrice: a later price move cannot change a ladder people ordered on
        uint256[] buys;
        uint256[] sells;
    }

    FathomVault public immutable vault;
    address public immutable base;
    address public immutable quote;
    MemePriceFeed public immutable feed;
    IOpenFourCore public immutable core;
    address public immutable memecoin;
    /// @notice The wallet that created the token on OpenFour. Its fills become public at settlement.
    address public immutable creator;
    uint64 public immutable startedAt;
    uint256 private immutable _feedScale;

    Order[] private _orders;
    mapping(uint64 batchId => Batch) private _batches;
    /// @dev One order per address per side per batch, so one address cannot fill a side. Public, like the side.
    mapping(uint64 batchId => mapping(address trader => mapping(bool isBuy => bool))) public hasOrdered;

    event OrderPlaced(uint256 indexed orderId, uint64 indexed batchId, address indexed trader, bool isBuy);
    event OrderCancelled(uint256 indexed orderId, uint64 indexed batchId, address indexed trader);
    event LadderSet(uint64 indexed batchId, uint64 basePrice, uint64 tickSize, uint8 numTicks);
    event CreatorFillPublic(uint256 indexed orderId, uint64 indexed batchId, euint64 fill);
    event BatchSettled(uint64 indexed batchId, uint64 price, uint256 buys, uint256 sells);

    error NotOpenFourToken(address token);
    error NotGraduated(address token);
    error WrongPool(address pool);
    error WrongFeed();
    error SideFull(uint64 batchId, bool isBuy);
    error BatchStillOpen(uint64 batchId);
    error BatchAlreadySettled(uint64 batchId);
    error NotTrader(uint256 orderId);
    error AlreadyCancelled(uint256 orderId);
    error StalePrice(uint256 updatedAt);
    error PriceOutsideLadder(int256 answer);
    error OneOrderPerSide(uint64 batchId, bool isBuy);

    constructor(FathomVault vault_, MemeWrapper base_, address quote_, MemePriceFeed feed_, IOpenFourCore core_) {
        address token_ = base_.underlying();
        address pool = address(feed_.pair());
        (address creator_, address openFourVault, bool exists) = _openFour(core_, token_);
        require(exists && creator_ != address(0), NotOpenFourToken(token_));
        require(IOpenFourVault(openFourVault).phase() == MIGRATED, NotGraduated(token_));
        // `migratedPools` is true for many addresses, so the pool must also be the V2 pair itself.
        require(
            IOpenFourToken(token_).migratedPools(pool) && FACTORY.getPair(token_, feed_.WBNB()) == pool,
            WrongPool(pool)
        );
        require(feed_.wrapper() == base_, WrongFeed());
        vault = vault_;
        base = address(base_);
        quote = quote_;
        feed = feed_;
        core = core_;
        memecoin = token_;
        creator = creator_;
        startedAt = uint64(block.timestamp);
        _feedScale = 10 ** feed_.decimals();
    }

    // --------------------------------------------------------------- orders

    /// @notice Places an order in the current batch. `size` is in base units, `limitTick` is a ladder index.
    /// The first order of a batch fixes the batch's ladder and tick around the feed price (`batchLadder`). Every
    /// order needs a fresh price.
    /// The size is clamped to `MAX_SIZE`, capped by what the trader's free vault balance can pay for, and set to 0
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
        require(!hasOrdered[batchId][msg.sender][isBuy], OneOrderPerSide(batchId, isBuy));
        hasOrdered[batchId][msg.sender][isBuy] = true;
        int256 answer = _freshAnswer();
        if (batch.basePrice == 0) {
            (batch.basePrice, batch.tickSize) = _ladderAt(answer);
            emit LadderSet(batchId, batch.basePrice, batch.tickSize, NUM_TICKS);
        }

        euint64 requested = FHE.fromExternal(size, inputProof);
        euint8 limit_ = FHE.fromExternal(limitTick, inputProof);
        orderId = _store(isBuy, batchId, requested, limit_, _top(batch.basePrice, batch.tickSize));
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
        // A batch that never had an order has no ladder and nothing to settle.
        if (batch.basePrice == 0) {
            emit BatchSettled(batchId, 0, 0, 0);
            return;
        }

        (uint8 priceTick, uint64 price) = referenceTick(batchId);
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

    /// @notice The feed price rounded to the nearest tick of `batchId`'s ladder, and that tick's index. Reverts on
    /// a stale price or a price outside the ladder; both are public values, so the revert leaks nothing.
    function referenceTick(uint64 batchId) public view returns (uint8 tick, uint64 price) {
        (uint64 base_, uint64 tickSize) = (_batches[batchId].basePrice, _batches[batchId].tickSize);
        int256 answer = _freshAnswer();
        uint256 low = uint256(base_) * _feedScale;
        uint256 high = uint256(_top(base_, tickSize)) * _feedScale;
        require(base_ > 0 && uint256(answer) >= low && uint256(answer) <= high, PriceOutsideLadder(answer));
        uint256 step = uint256(tickSize) * _feedScale;
        tick = uint8((uint256(answer) - low + step / 2) / step);
        price = base_ + uint64(tick) * tickSize;
    }

    /// @notice A batch's ladder: tick i is at `basePrice + i * tickSize`, for i in 0..numTicks-1. For the current
    /// batch before its first order, this is the ladder the next order would fix at the current feed price.
    /// A past batch with no orders returns zeros.
    function batchLadder(uint64 batchId) external view returns (uint64 basePrice, uint64 tickSize, uint8 numTicks) {
        (basePrice, tickSize) = (_batches[batchId].basePrice, _batches[batchId].tickSize);
        if (basePrice == 0 && batchId == currentBatch()) (basePrice, tickSize) = _ladderAt(_freshAnswer());
        return (basePrice, tickSize, NUM_TICKS);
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

    /// @notice Encrypted handles of an order. Only the trader (and, for fills, their auditors) can decrypt them,
    /// except the creator's fills, which anyone can decrypt after settlement.
    function orderHandles(
        uint256 orderId
    ) external view returns (euint64 size, euint8 limit, euint64 locked, euint64 fill) {
        Order storage o = _orders[orderId];
        return (o.size, o.limit, o.locked, o.fill);
    }

    // ------------------------------------------------------------- internal

    /// @dev The creator, OpenFour vault and `exists` flag of a token. `tokens` returns 20 values, too many for the
    /// stack, so they are read as 20 words: a string's word is only its offset and is not used.
    function _openFour(IOpenFourCore core_, address token_) private view returns (address, address, bool) {
        (bool ok, bytes memory data) = address(core_).staticcall(abi.encodeCall(IOpenFourCore.tokens, (token_)));
        require(ok, NotOpenFourToken(token_));
        uint256[20] memory word = abi.decode(data, (uint256[20]));
        return (address(uint160(word[1])), address(uint160(word[10])), word[17] == 1);
    }

    /// @dev A ladder centred on `answer`: a tick of 1% of the price, rounded, at least 1, and tick 0 placed so that
    /// the nearest tick price lands at index NUM_TICKS / 2.
    function _ladderAt(int256 answer) internal view returns (uint64 basePrice, uint64 tickSize) {
        uint256 tick = (uint256(answer) + 50 * _feedScale) / (100 * _feedScale);
        if (tick == 0) tick = 1;
        uint256 step = tick * _feedScale;
        uint256 centre = ((uint256(answer) + step / 2) / step) * tick;
        uint256 below = uint256(NUM_TICKS / 2) * tick;
        uint256 span = uint256(NUM_TICKS - 1) * tick;
        require(centre > below && centre - below + span <= PRICE_CAP, PriceOutsideLadder(answer));
        return (uint64(centre - below), uint64(tick));
    }

    function _freshAnswer() internal view returns (int256 answer) {
        uint256 updatedAt;
        (, answer, , updatedAt, ) = feed.latestRoundData();
        require(answer > 0 && block.timestamp - updatedAt <= MAX_PRICE_AGE, StalePrice(updatedAt));
    }

    /// @dev Price of a ladder's top tick. Buys lock funds at this price.
    function _top(uint64 base_, uint64 tickSize) internal pure returns (uint64) {
        return base_ + uint64(NUM_TICKS - 1) * tickSize;
    }

    function _store(
        bool isBuy,
        uint64 batchId,
        euint64 requested,
        euint8 limit_,
        uint64 top
    ) internal returns (uint256 id) {
        (euint64 locked, euint64 effective) = _lock(isBuy, requested, top);
        id = _orders.length;
        _orders.push(Order(msg.sender, batchId, isBuy, false, effective, limit_, locked, euint64.wrap(0)));
        _own(effective);
        _own(limit_);
        _own(locked);
    }

    /// @dev Clamps the size, then locks funds from the trader's free vault balance. The vault clamps the lock to
    /// the balance, so there is no overdraft and no revert.
    function _lock(bool isBuy, euint64 requested, uint64 top) internal returns (euint64 locked, euint64 effective) {
        euint64 size = FHE.select(FHE.le(requested, MAX_SIZE), requested, FHE.asEuint64(MAX_SIZE));
        if (isBuy) {
            // The limit is encrypted, so a buy locks enough for the top tick; the rest is refunded at settlement.
            euint64 wanted = FHE.mul(size, top);
            FHE.allowTransient(wanted, address(vault));
            locked = vault.lock(msg.sender, quote, wanted);
            // What the lock pays for at the top tick. Division by a public value is allowed.
            effective = FHE.div(locked, top);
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
            // In a batch with orders on one side only, every fill is the same known encryption of 0, so the others'
            // fills open with the creator's. That tells nobody anything: such a batch never fills.
            if (o.trader == creator) {
                FHE.makePubliclyDecryptable(f);
                emit CreatorFillPublic(ids[i], o.batchId, f);
            }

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
