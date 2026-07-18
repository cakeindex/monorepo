// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal boundary to the portfolio accounting system owned by the blocked accounting
/// issue. Values are denominated in native USDC's six-decimal units.
/// @dev `complete` may only be true when every NAV-affecting HyperCore action through `coreBlock`
/// is finalized. CoreWriter enqueue success is never sufficient. `settledRemoteAssets` excludes
/// USDC already recognized as idle by the vault and must count every in-flight asset exactly once.
/// `transferNonce` binds a report to the vault-initiated Core liquidity return. On its complete
/// report, `receivedTransferAssets` is the exact native-USDC amount delivered on HyperEVM (zero is
/// valid for a rejected action), never the requested nominal amount. The provider must source
/// `coreBlock` from HyperCore's L1-block precompile, advance `sequence` for every report change,
/// normalize Core's eight-decimal USDC units without truncation, and exclude idle USDC plus reward
/// and withdrawal liabilities from remote equity.
/// The vault is fail-closed when this latest report differs from its explicit on-chain checkpoint;
/// an operator must checkpoint each report before any price-sensitive lifecycle call can execute.
interface ICakeAccountingProvider {
    struct Accounting {
        uint256 settledRemoteAssets;
        uint256 receivedTransferAssets;
        uint64 sequence;
        uint64 coreBlock;
        uint64 transferNonce;
        uint48 observedAt;
        bool complete;
        bool transferInFlight;
    }

    function latestAccounting() external view returns (Accounting memory accounting);
}
