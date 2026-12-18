// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @notice Day 1 measurement only, not the market. Runs the mode A maths from PRD section 3.4 to measure
/// its gas and HCU. No access control and no real funds.
contract MatchBench is ZamaBscConfig {
    struct Order {
        address trader;
        euint64 size; // base, 6 decimals
        euint8 limit; // tick index
        euint64 locked; // buy: quote locked. sell: base locked
        euint64 fill;
    }

    uint8 internal constant PRICE_TICK = 5;
    uint64 internal constant PRICE = 438; // whole quote units per base unit, both sides 6 decimals
    uint64 internal constant MAX_PRICE = 456;

    Order[] internal _buys;
    Order[] internal _sells;
    mapping(address trader => euint64) internal _base;
    mapping(address trader => euint64) internal _quote;
    euint64 internal _probe;

    event Settled(uint256 buys, uint256 sells, bool full);

    function place(
        bool isBuy,
        externalEuint64 size_,
        externalEuint8 limit_,
        bytes calldata inputProof
    ) external {
        _store(isBuy, msg.sender, FHE.fromExternal(size_, inputProof), FHE.fromExternal(limit_, inputProof));
    }

    /// @notice Fills the book with trivially encrypted orders, each from a different trader address.
    function seed(uint256 buys, uint256 sells) external {
        _seed(buys, sells);
    }

    /// @notice One encrypted comparison plus one select, the unit cost of an eligibility check.
    function compareSelect(uint256 i) external {
        _probe = _eligible(_buys[i], true);
        FHE.allowThis(_probe);
    }

    /// @param full false: compute and store fills only. true: also move balances.
    function settle(bool full) external {
        _settle(full);
    }

    function fillOf(bool isBuy, uint256 i) external view returns (euint64) {
        return isBuy ? _buys[i].fill : _sells[i].fill;
    }

    function balancesOf(address trader) external view returns (euint64 base, euint64 quote) {
        return (_base[trader], _quote[trader]);
    }

    function _seed(uint256 buys, uint256 sells) internal {
        for (uint256 i = 0; i < buys + sells; i++) {
            bool isBuy = i < buys;
            _store(
                isBuy,
                address(uint160(0x1000 + i)),
                FHE.asEuint64(uint64((i + 1) * 1e6)),
                FHE.asEuint8(isBuy ? PRICE_TICK + 1 : PRICE_TICK - 1)
            );
        }
    }

    function _store(bool isBuy, address trader, euint64 size_, euint8 limit_) internal {
        // A buy locks the worst case, size * top of ladder, because its limit is encrypted.
        euint64 locked = isBuy ? FHE.mul(size_, MAX_PRICE) : size_;
        FHE.allowThis(size_);
        FHE.allowThis(limit_);
        FHE.allowThis(locked);
        (isBuy ? _buys : _sells).push(Order(trader, size_, limit_, locked, euint64.wrap(0)));
    }

    function _eligible(Order storage o, bool isBuy) internal returns (euint64) {
        ebool ok = isBuy ? FHE.ge(o.limit, PRICE_TICK) : FHE.le(o.limit, PRICE_TICK);
        return FHE.select(ok, o.size, FHE.asEuint64(0));
    }

    function _settle(bool full) internal {
        (euint64[] memory eb, euint64 totalBuy) = _eligibleSide(_buys, true);
        (euint64[] memory es, euint64 totalSell) = _eligibleSide(_sells, false);
        euint64 volume = FHE.min(totalBuy, totalSell);
        _fillSide(_buys, eb, volume, true, full);
        _fillSide(_sells, es, volume, false, full);
        emit Settled(_buys.length, _sells.length, full);
    }

    function _eligibleSide(
        Order[] storage side,
        bool isBuy
    ) internal returns (euint64[] memory eligible, euint64 total) {
        eligible = new euint64[](side.length);
        for (uint256 i = 0; i < side.length; i++) eligible[i] = _eligible(side[i], isBuy);
        total = FHE.sum(eligible);
    }

    function _fillSide(
        Order[] storage side,
        euint64[] memory eligible,
        euint64 remaining,
        bool isBuy,
        bool full
    ) internal {
        for (uint256 i = 0; i < side.length; i++) {
            Order storage o = side[i];
            euint64 f = FHE.min(eligible[i], remaining);
            if (i + 1 < side.length) remaining = FHE.sub(remaining, f);
            o.fill = f;
            FHE.allowThis(f);
            FHE.allow(f, o.trader);
            if (!full) continue;

            euint64 cost = FHE.mul(f, PRICE);
            if (isBuy) {
                _credit(_base, o.trader, f);
                _credit(_quote, o.trader, FHE.sub(o.locked, cost));
            } else {
                _credit(_quote, o.trader, cost);
                _credit(_base, o.trader, FHE.sub(o.locked, f));
            }
        }
    }

    function _credit(mapping(address => euint64) storage book, address trader, euint64 amount) internal {
        euint64 updated = FHE.add(book[trader], amount);
        book[trader] = updated;
        FHE.allowThis(updated);
        FHE.allow(updated, trader);
    }
}

/// @notice Runs the whole benchmark in a constructor, so `eth_estimateGas` can run it against the live
/// chain 97 host contracts without a funded wallet. Never deployed.
contract MatchProbe is MatchBench {
    constructor(uint256 buys, uint256 sells, uint8 mode) {
        _seed(buys, sells);
        if (mode > 0) _settle(mode == 2);
    }
}

/// @notice Checks a relayer input proof on-chain inside a constructor. Never deployed.
contract InputProbe is ZamaBscConfig {
    constructor(externalEuint64 value, bytes memory inputProof) {
        FHE.allowThis(FHE.add(FHE.fromExternal(value, inputProof), 1));
    }
}
