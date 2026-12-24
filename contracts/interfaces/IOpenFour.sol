// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

// The few OpenFour calls Fathom makes, with the signatures published (MIT) in
// github.com/four-meme-community/openfour-docs, contracts/interfaces.

interface IOpenFourCore {
    function tokens(
        address token_
    )
        external
        view
        returns (
            uint32 version,
            address creator,
            uint256 presetId,
            address token,
            string memory name,
            string memory symbol,
            uint256 maxSupply,
            uint256 saleAmount,
            uint256 raiseAmount,
            address quoteAsset,
            address vault,
            address curveModule,
            address tradeModule,
            address migrateModule,
            address tokenModule,
            address customData,
            uint256 createBlock,
            bool exists,
            bool paused,
            bool antiSniperEnabled
        );
}

interface IOpenFourVault {
    /// @dev 0 Created, 1 Trading, 2 MigratePending, 3 Migrated, 4 Terminal, 5 SoldOut.
    function phase() external view returns (uint8);
}

interface IOpenFourToken {
    /// @dev True for every pool address OpenFour watches, from the token's creation on, not only for the live pool.
    function migratedPools(address pool) external view returns (bool);
}
