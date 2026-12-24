// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IOpenFourCore, IOpenFourToken, IOpenFourVault} from "../interfaces/IOpenFour.sol";
import {MockERC20} from "./MockERC20.sol";

/// @notice Test stand-ins for the OpenFour contracts that FathomMemeMarket reads. The real ones are checked with
/// evidence/fourmeme/check-real-token.ts.
contract MockOpenFourToken is MockERC20, IOpenFourToken {
    mapping(address pool => bool) public migratedPools;

    constructor() MockERC20("Test Meme", "TMEME", 18) {}

    function setMigratedPool(address pool, bool enabled) external {
        migratedPools[pool] = enabled;
    }
}

contract MockOpenFourVault is IOpenFourVault {
    uint8 public phase = 1;

    function setPhase(uint8 phase_) external {
        phase = phase_;
    }
}

/// @dev Answers `tokens(address)` with the real core's 20-word layout, strings included, as raw bytes: 20 return values
/// do not fit the compiler's stack.
contract MockOpenFourCore {
    struct Runtime {
        address creator;
        address vault;
        bool exists;
    }

    mapping(address token => Runtime) private _tokens;

    function create(address token, address creator, address vault) external {
        _tokens[token] = Runtime(creator, vault, true);
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        require(bytes4(input) == IOpenFourCore.tokens.selector);
        address token = abi.decode(input[4:], (address));
        Runtime storage r = _tokens[token];
        uint256 name = 20 * 32; // where the name starts; the symbol follows it
        return
            bytes.concat(
                abi.encode(1, r.creator, 0, r.exists ? token : address(0), name, name + 64, 0, 0, 0, address(0)),
                abi.encode(r.vault, address(0), address(0), address(0), address(0), address(0), 0, r.exists, false, false),
                abi.encode(9, bytes32("Test Meme"), 5, bytes32("TMEME"))
            );
    }
}
