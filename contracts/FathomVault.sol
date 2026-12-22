// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title FathomVault
/// @notice Holds confidential ERC-7984 tokens and keeps an encrypted balance per trader per token.
/// @dev Trust model, stated exactly:
/// - Before `finalize()`, the owner can list tokens and register markets. A registered market can call `lock`
///   and `credit`, so an owner who registers a contract of their own as a market can read a trader's balance
///   (through the handle `lock` returns) and move it (test/attacks/08-rogue-market.ts shows this). No balance
///   handle is ever allowed to the owner directly.
/// - `finalize()` is one-way. It freezes the token and market lists and renounces ownership, so after it nobody
///   can list a token or add or remove a market: the owner is the zero address, so `addToken`, `setMarket` and
///   `finalize` revert permanently with `OwnableUnauthorizedAccount` (the `SetupFinalized` check behind it is
///   never reached). From then on only the markets registered before it can call
///   `lock` and `credit`, and no market can be removed, so funds locked in an open order cannot be trapped.
/// - Each registered market (FathomMarket) only ever locks for `msg.sender` of `placeOrder` and credits the
///   order's own trader; it has no owner or admin key. Check `finalized()` and `owner()` on chain:
///   `pnpm verify` does.
///
/// ERC-7984 API used (OpenZeppelin Confidential Contracts 0.5.3,
/// https://docs.openzeppelin.com/confidential-contracts/api/token and
/// https://docs.zama.org/protocol/tokens/confidential-wrapper):
/// - `setOperator(address operator, uint48 until)`: the trader makes this vault an operator before depositing.
/// - `confidentialTransferFrom(address from, address to, euint64 amount) returns (euint64 transferred)`:
///   needs the caller to be allowed on `amount` and to be an operator of `from`. On a short balance it does not
///   revert: it moves 0 (`ERC7984._update` uses `FHESafeMath.tryDecrease`). The caller gets transient access
///   to `transferred`.
/// - `confidentialTransfer(address to, euint64 amount) returns (euint64)`: same rules, from this vault.
contract FathomVault is ZamaBscConfig, Ownable2Step {
    uint256 public constant MAX_AUDITORS = 3;

    address[] private _tokens;
    mapping(address token => bool) public isToken;
    mapping(address market => bool) public isMarket;
    mapping(address trader => mapping(address token => euint64)) private _balances;
    mapping(address trader => address[]) private _auditors;
    /// @notice True once the token and market lists are frozen and ownership is renounced.
    bool public finalized;

    event TokenAdded(address indexed token);
    event MarketSet(address indexed market, bool allowed);
    event Deposited(address indexed trader, address indexed token);
    event Withdrawn(address indexed trader, address indexed token);
    event AuditorGranted(address indexed trader, address indexed auditor);
    event AuditorRevoked(address indexed trader, address indexed auditor);
    event Finalized(address[] tokens);

    error UnsupportedToken(address token);
    error NotMarket(address caller);
    error NotAllowed(address caller);
    error TooManyAuditors();
    error InvalidAuditor(address auditor);
    error SetupFinalized();
    error UseFinalize();

    constructor(address owner_) Ownable(owner_) {}

    modifier onlyMarket() {
        require(isMarket[msg.sender], NotMarket(msg.sender));
        _;
    }

    // ---------------------------------------------------------------- admin

    modifier beforeFinalize() {
        require(!finalized, SetupFinalized());
        _;
    }

    function addToken(address token) external onlyOwner beforeFinalize {
        if (isToken[token]) return;
        isToken[token] = true;
        _tokens.push(token);
        emit TokenAdded(token);
    }

    function setMarket(address market, bool allowed) external onlyOwner beforeFinalize {
        isMarket[market] = allowed;
        emit MarketSet(market, allowed);
    }

    /// @notice Freezes the token and market lists for good and renounces ownership. One-way.
    function finalize() external onlyOwner beforeFinalize {
        finalized = true;
        emit Finalized(_tokens);
        _transferOwnership(address(0));
    }

    /// @dev Ownership only ends through `finalize()`, so the lists are always frozen when nobody owns the vault.
    function renounceOwnership() public view override onlyOwner {
        revert UseFinalize();
    }

    // ------------------------------------------------------- deposit / withdraw

    /// @notice Pulls `amount` of `token` from the caller and credits what actually arrived.
    /// The caller must first call `token.setOperator(vault, until)`. If the token balance is short, the token
    /// moves 0 and 0 is credited; nothing reverts on the encrypted amount.
    function deposit(
        address token,
        externalEuint64 amount,
        bytes calldata inputProof
    ) external returns (euint64 credited) {
        require(isToken[token], UnsupportedToken(token));
        euint64 requested = FHE.fromExternal(amount, inputProof);
        FHE.allowTransient(requested, token);
        credited = IERC7984(token).confidentialTransferFrom(msg.sender, address(this), requested);
        _setBalance(msg.sender, token, FHE.add(_balances[msg.sender][token], credited));
        emit Deposited(msg.sender, token);
    }

    /// @notice Withdraws `amount`, clamped to the caller's free balance. Funds locked in open orders are not part
    /// of the balance. Asking for more than the balance withdraws the whole balance; nothing reverts on it.
    function withdraw(
        address token,
        externalEuint64 amount,
        bytes calldata inputProof
    ) external returns (euint64 withdrawn) {
        require(isToken[token], UnsupportedToken(token));
        euint64 requested = FHE.fromExternal(amount, inputProof);
        euint64 balance = _balances[msg.sender][token];
        withdrawn = FHE.select(FHE.le(requested, balance), requested, balance);
        _setBalance(msg.sender, token, FHE.sub(balance, withdrawn));
        FHE.allowThis(withdrawn);
        FHE.allow(withdrawn, msg.sender);
        FHE.allowTransient(withdrawn, token);
        IERC7984(token).confidentialTransfer(msg.sender, withdrawn);
        emit Withdrawn(msg.sender, token);
    }

    // -------------------------------------------------------------- markets

    /// @notice Moves up to `amount` from a trader's free balance into an order, clamped to the balance.
    /// Returns what was locked, allowed to the market and the trader.
    function lock(address trader, address token, euint64 amount) external onlyMarket returns (euint64 locked) {
        require(isToken[token], UnsupportedToken(token));
        require(FHE.isAllowed(amount, msg.sender), NotAllowed(msg.sender));
        euint64 balance = _balances[trader][token];
        locked = FHE.select(FHE.le(amount, balance), amount, balance);
        _setBalance(trader, token, FHE.sub(balance, locked));
        FHE.allowThis(locked);
        FHE.allow(locked, msg.sender);
        FHE.allow(locked, trader);
    }

    /// @notice Credits a fill, a refund or an unlock to a trader's free balance. The market must give this vault
    /// transient access to `amount` first.
    function credit(address trader, address token, euint64 amount) external onlyMarket {
        require(isToken[token], UnsupportedToken(token));
        require(FHE.isAllowed(amount, msg.sender), NotAllowed(msg.sender));
        _setBalance(trader, token, FHE.add(_balances[trader][token], amount));
    }

    // ------------------------------------------------------------- auditors
    // Auditor UI is a stretch goal; the contract side is here because it is a few lines and is tested.

    /// @notice Lets `auditor` decrypt the caller's balances now and from now on. View rights only: an auditor
    /// cannot call `withdraw` for the trader, and markets only act for `msg.sender`.
    function grantAuditor(address auditor) external {
        require(auditor != address(0) && auditor != msg.sender, InvalidAuditor(auditor));
        address[] storage list = _auditors[msg.sender];
        for (uint256 i = 0; i < list.length; i++) if (list[i] == auditor) return;
        require(list.length < MAX_AUDITORS, TooManyAuditors());
        list.push(auditor);
        for (uint256 i = 0; i < _tokens.length; i++) {
            euint64 balance = _balances[msg.sender][_tokens[i]];
            if (FHE.isInitialized(balance)) FHE.allow(balance, auditor);
        }
        emit AuditorGranted(msg.sender, auditor);
    }

    /// @notice Stops sharing new values with `auditor`. Values already shared stay readable to them: the FHE
    /// access list cannot take back a grant.
    function revokeAuditor(address auditor) external {
        address[] storage list = _auditors[msg.sender];
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == auditor) {
                list[i] = list[list.length - 1];
                list.pop();
                emit AuditorRevoked(msg.sender, auditor);
                return;
            }
        }
    }

    // ---------------------------------------------------------------- views

    function balanceOf(address trader, address token) external view returns (euint64) {
        return _balances[trader][token];
    }

    function auditorsOf(address trader) external view returns (address[] memory) {
        return _auditors[trader];
    }

    function tokens() external view returns (address[] memory) {
        return _tokens;
    }

    // ------------------------------------------------------------- internal

    /// @dev Every balance write: this contract, the trader and the trader's auditors. Never the owner.
    function _setBalance(address trader, address token, euint64 value) internal {
        _balances[trader][token] = value;
        FHE.allowThis(value);
        FHE.allow(value, trader);
        address[] storage list = _auditors[trader];
        for (uint256 i = 0; i < list.length; i++) FHE.allow(value, list[i]);
    }
}
