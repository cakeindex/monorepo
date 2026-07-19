import { parseAbi } from "viem";

/**
 * Minimal keeper-facing ABI expected from the rebalance controller delivered by
 * the contract work that blocks issue #15. Keeping it here makes reconciliation
 * with the audited artifact a single-file change.
 *
 * The keeper never supplies prices, allocations, sizes, or order identifiers.
 * `advanceRebalance` is guarded by the exact state hash returned by
 * `keeperStatus`, while the controller derives every economic input on-chain.
 */
export const rebalanceControllerAbi = parseAbi([
  "function keeperInterfaceVersion() view returns (uint256)",
  "function vault() view returns (address)",
  "function coreWriter() view returns (address)",
  "function coreWriterAccount() view returns (address)",
  "function KEEPER_ROLE() view returns (bytes32)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function keeperStatus() view returns (uint64 blockNumber, uint64 blockTimestamp, uint64 epoch, uint8 phase, uint8 action, uint64 stateVersion, bytes32 planHash, bytes32 stateHash, uint64 windowOpensAt, uint64 windowClosesAt, uint64 planExpiresAt, uint64 nextActionAfter, uint32 pendingCoreWriterActions, uint32 openOrders, uint32 partialFillOrders, uint32 filledOrders, uint32 canceledOrders, uint32 rejectedOrders, uint32 drawdownBps, bool accountingHealthy, bool riskTripped, bool paused)",
  "function advanceRebalance(bytes32 expectedStateHash, uint32 maxOperations)",
  "function verifyCoreState(uint64 epoch, uint64 stateVersion, bytes32 stateHash) view returns (uint8 status, uint64 coreBlockNumber, uint32 openOrders, uint32 partialFillOrders, uint32 filledOrders, uint32 canceledOrders, uint32 rejectedOrders, bytes32 reason)",
]);

export const CORE_USER_EXISTS_PRECOMPILE =
  "0x0000000000000000000000000000000000000810" as const;

export const CORE_VERIFICATION_STATUS = {
  pending: 0,
  satisfied: 1,
  rejected: 2,
} as const;
