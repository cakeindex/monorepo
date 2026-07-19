// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ICakeProtocolTestTarget } from "../interfaces/ICakeProtocolTestTarget.sol";
import { CoreWriterSimulator } from "../mocks/CoreWriterSimulator.sol";

/// @notice Keeps expected safe-failure classification outside the stateful
///         handler so the handler itself remains deployable under EIP-170.
contract FailureClassifier {
    function isExpectedProtocol(bytes4 selector) external pure returns (bool) {
        return selector == ICakeProtocolTestTarget.Unauthorized.selector
            || selector == ICakeProtocolTestTarget.ZeroAddress.selector
            || selector == ICakeProtocolTestTarget.ZeroAmount.selector
            || selector == ICakeProtocolTestTarget.Paused.selector
            || selector == ICakeProtocolTestTarget.NotPaused.selector
            || selector == ICakeProtocolTestTarget.TransferFailed.selector
            || selector == ICakeProtocolTestTarget.InsufficientBalance.selector
            || selector == ICakeProtocolTestTarget.InsufficientAllowance.selector
            || selector == ICakeProtocolTestTarget.Insolvent.selector
            || selector == ICakeProtocolTestTarget.DepositCapExceeded.selector
            || selector == ICakeProtocolTestTarget.ZeroShares.selector
            || selector == ICakeProtocolTestTarget.InactiveAsset.selector
            || selector == ICakeProtocolTestTarget.PlanInProgress.selector
            || selector == ICakeProtocolTestTarget.NoExecutablePlan.selector
            || selector == ICakeProtocolTestTarget.PlanDelayActive.selector
            || selector == ICakeProtocolTestTarget.PlanExpired.selector
            || selector == ICakeProtocolTestTarget.RiskLimitExceeded.selector
            || selector == ICakeProtocolTestTarget.InsufficientCollateral.selector
            || selector == ICakeProtocolTestTarget.OracleReadFailed.selector
            || selector == ICakeProtocolTestTarget.MalformedOracleRead.selector
            || selector == ICakeProtocolTestTarget.InvalidOraclePrice.selector
            || selector == ICakeProtocolTestTarget.StaleOraclePrice.selector
            || selector == ICakeProtocolTestTarget.ManipulatedOraclePrice.selector
            || selector == ICakeProtocolTestTarget.MalformedCoreRead.selector
            || selector == ICakeProtocolTestTarget.InconsistentCoreRead.selector
            || selector == ICakeProtocolTestTarget.RetryLimitExceeded.selector
            || selector == ICakeProtocolTestTarget.OpenOrdersRemain.selector;
    }

    function isExpectedCore(bytes4 selector) external pure returns (bool) {
        return selector == CoreWriterSimulator.ProcessingTooEarly.selector
            || selector == CoreWriterSimulator.InvalidSubmission.selector
            || selector == CoreWriterSimulator.InvalidFill.selector
            || selector == CoreWriterSimulator.TerminalSubmission.selector;
    }
}
