// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { ICakeAccountingProvider } from "../../src/interfaces/ICakeAccountingProvider.sol";

contract MockAccountingProvider is ICakeAccountingProvider {
    Accounting private _accounting;

    function setAccounting(Accounting calldata accounting_) external {
        _accounting = accounting_;
    }

    function latestAccounting() external view override returns (Accounting memory accounting) {
        return _accounting;
    }
}
