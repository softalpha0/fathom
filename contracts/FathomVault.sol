// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title FathomVault
/// @notice Holds confidential ERC-7984 tokens and keeps an encrypted balance per trader per token.
/// Markets registered by the owner can move funds between a balance and an order; nobody else can.
/// The owner can register tokens and markets but cannot read or move any balance.
contract FathomVault is ZamaBscConfig, IERC7984Receiver, Ownable2Step {
    uint256 public constant MAX_AUDITORS = 3;

    address[] private _tokens;
    mapping(address token => bool) public isToken;
    mapping(address market => bool) public isMarket;
    mapping(address trader => mapping(address token => euint64)) private _balances;
    mapping(address trader => address[]) private _auditors;

    event TokenAdded(address indexed token);
    event MarketSet(address indexed market, bool allowed);
    event Deposited(address indexed trader, address indexed token);
    event Withdrawn(address indexed trader, address indexed token);
    event AuditorGranted(address indexed trader, address indexed auditor);
    event AuditorRevoked(address indexed trader, address indexed auditor);

    error UnsupportedToken(address token);
    error NotMarket(address caller);
    error NotAllowed(address caller);
    error TooManyAuditors();
    error InvalidAuditor(address auditor);

    constructor(address owner_) Ownable(owner_) {}

    modifier onlyMarket() {
        require(isMarket[msg.sender], NotMarket(msg.sender));
        _;
    }

    // ---------------------------------------------------------------- admin

    function addToken(address token) external onlyOwner {
        if (isToken[token]) return;
        isToken[token] = true;
        _tokens.push(token);
        emit TokenAdded(token);
    }

    function setMarket(address market, bool allowed) external onlyOwner {
        isMarket[market] = allowed;
        emit MarketSet(market, allowed);
    }

    // ------------------------------------------------------- deposit / withdraw

    /// @notice Deposit by calling `token.confidentialTransferAndCall(vault, amount, proof, "")`.
    /// The token calls this back with the amount it actually moved.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata
    ) external returns (ebool) {
        require(isToken[msg.sender], UnsupportedToken(msg.sender));
        _credit(from, msg.sender, amount);
        emit Deposited(from, msg.sender);
        ebool accepted = FHE.asEbool(true);
        FHE.allowThis(accepted);
        FHE.allowTransient(accepted, msg.sender);
        return accepted;
    }

    /// @notice Withdraws up to `amount` of the caller's available balance. Never reverts on an encrypted
    /// condition: asking for more than the balance withdraws the whole balance.
    function withdraw(
        address token,
        externalEuint64 amount,
        bytes calldata inputProof
    ) external returns (euint64 withdrawn) {
        require(isToken[token], UnsupportedToken(token));
        euint64 balance = _balances[msg.sender][token];
        withdrawn = FHE.min(FHE.fromExternal(amount, inputProof), balance);
        _setBalance(msg.sender, token, FHE.sub(balance, withdrawn));
        FHE.allowThis(withdrawn);
        FHE.allow(withdrawn, msg.sender);
        FHE.allowTransient(withdrawn, token);
        IERC7984(token).confidentialTransfer(msg.sender, withdrawn);
        emit Withdrawn(msg.sender, token);
    }

    // -------------------------------------------------------------- markets

    /// @notice Moves up to `amount` from a trader's balance into an order. Returns what was moved.
    function reserve(address trader, address token, euint64 amount) external onlyMarket returns (euint64 reserved) {
        require(isToken[token], UnsupportedToken(token));
        require(FHE.isAllowed(amount, msg.sender), NotAllowed(msg.sender));
        euint64 balance = _balances[trader][token];
        reserved = FHE.min(amount, balance);
        _setBalance(trader, token, FHE.sub(balance, reserved));
        FHE.allowThis(reserved);
        FHE.allow(reserved, msg.sender);
        FHE.allow(reserved, trader);
    }

    /// @notice Credits a fill or a refund to a trader. The market must grant this vault transient access first.
    function credit(address trader, address token, euint64 amount) external onlyMarket {
        require(isToken[token], UnsupportedToken(token));
        require(FHE.isAllowed(amount, msg.sender), NotAllowed(msg.sender));
        _credit(trader, token, amount);
    }

    // ------------------------------------------------------------- auditors

    /// @notice Lets `auditor` decrypt the caller's balances now and from now on. View rights only.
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

    /// @notice Stops sharing new values with `auditor`. Values already shared stay readable to them:
    /// the FHE access list has no way to take back a grant.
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

    function _credit(address trader, address token, euint64 amount) internal {
        _setBalance(trader, token, FHE.add(_balances[trader][token], amount));
    }

    function _setBalance(address trader, address token, euint64 value) internal {
        _balances[trader][token] = value;
        FHE.allowThis(value);
        FHE.allow(value, trader);
        address[] storage list = _auditors[trader];
        for (uint256 i = 0; i < list.length; i++) FHE.allow(value, list[i]);
    }
}
