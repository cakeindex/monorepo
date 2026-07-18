// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Vault-facing adapter for HyperCore's canonical read precompiles.
/// @dev This is deliberately an adapter interface, not an interface to the precompile addresses.
/// HyperCore read precompiles accept raw ABI arguments without Solidity selectors. The issue #4
/// adapter must perform those bounded-gas staticcalls and exact-length response checks.
interface IHyperCoreEquitySource {
    /// @dev Exact layout returned by HyperCore's accountMarginSummary precompile (0x080f).
    struct AccountMarginSummary {
        int64 accountValue;
        uint64 marginUsed;
        uint64 ntlPos;
        int64 rawUsd;
    }

    /// @dev Exact layout returned by HyperCore's position2 precompile (0x0813).
    struct Position {
        int64 szi;
        uint64 entryNtl;
        int64 isolatedRawUsd;
        uint32 leverage;
        bool isIsolated;
    }

    /// @dev Exact layout returned by HyperCore's spotBalance precompile (0x0801).
    struct SpotBalance {
        uint64 total;
        uint64 hold;
        uint64 entryNtl;
    }

    function l1BlockNumber() external view returns (uint64);

    function spotBalance(address user, uint64 token) external view returns (SpotBalance memory);

    function accountMarginSummary(uint32 perpDexIndex, address user)
        external
        view
        returns (AccountMarginSummary memory);

    function position(address user, uint32 asset) external view returns (Position memory);

    function markPx(uint32 asset) external view returns (uint64);
}
