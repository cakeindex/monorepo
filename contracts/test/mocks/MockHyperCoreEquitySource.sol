// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { IHyperCoreEquitySource } from "../../src/interfaces/IHyperCoreEquitySource.sol";

contract MockHyperCoreEquitySource is IHyperCoreEquitySource {
    uint64 public l1Block = 1;
    SpotBalance internal _spotBalance;
    mapping(uint32 => AccountMarginSummary) internal _summaries;
    mapping(uint32 => Position) internal _positions;
    mapping(uint32 => uint64) internal _markPrices;

    bool public revertL1Read;
    bool public revertSpotRead;
    bool public revertSummaryRead;
    bool public revertPositionRead;
    bool public revertMarkRead;
    bool public malformedMarkRead;

    function setL1Block(uint64 value) external {
        l1Block = value;
    }

    function setSpotBalance(uint64 total, uint64 hold, uint64 entryNtl) external {
        _spotBalance = SpotBalance(total, hold, entryNtl);
    }

    function setSummary(
        uint32 dex,
        int64 accountValue,
        uint64 marginUsed,
        uint64 ntlPos,
        int64 rawUsd
    ) external {
        _summaries[dex] = AccountMarginSummary(accountValue, marginUsed, ntlPos, rawUsd);
    }

    function setPosition(
        uint32 assetId,
        int64 szi,
        uint64 entryNtl,
        int64 isolatedRawUsd,
        uint32 leverage,
        bool isIsolated
    ) external {
        _positions[assetId] = Position(szi, entryNtl, isolatedRawUsd, leverage, isIsolated);
    }

    function setMarkPrice(uint32 assetId, uint64 markPrice) external {
        _markPrices[assetId] = markPrice;
    }

    function setFailures(
        bool l1Read,
        bool spotRead,
        bool summaryRead,
        bool positionRead,
        bool markRead,
        bool malformedMark
    ) external {
        revertL1Read = l1Read;
        revertSpotRead = spotRead;
        revertSummaryRead = summaryRead;
        revertPositionRead = positionRead;
        revertMarkRead = markRead;
        malformedMarkRead = malformedMark;
    }

    function l1BlockNumber() external view returns (uint64) {
        if (revertL1Read) revert("L1_READ");
        return l1Block;
    }

    function spotBalance(address, uint64) external view returns (SpotBalance memory) {
        if (revertSpotRead) revert("SPOT_READ");
        return _spotBalance;
    }

    function accountMarginSummary(uint32 perpDexIndex, address)
        external
        view
        returns (AccountMarginSummary memory)
    {
        if (revertSummaryRead) revert("SUMMARY_READ");
        return _summaries[perpDexIndex];
    }

    function position(address, uint32 assetId) external view returns (Position memory) {
        if (revertPositionRead) revert("POSITION_READ");
        return _positions[assetId];
    }

    function markPx(uint32 assetId) external view returns (uint64 markPrice) {
        if (revertMarkRead) revert("MARK_READ");
        if (malformedMarkRead) {
            assembly ("memory-safe") {
                return(0, 0)
            }
        }
        return _markPrices[assetId];
    }
}

