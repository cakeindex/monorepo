// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IConversionTestTarget {
    error UnsupportedDecimals(uint8 decimals);
    error ConversionOverflow();

    function toWad(uint256 amount, uint8 decimals, bool roundUp) external pure returns (uint256);
    function fromWad(uint256 wadAmount, uint8 decimals, bool roundUp) external pure returns (uint256);
    function valueWad(uint256 amount, uint8 decimals, uint256 priceWad, bool roundUp) external pure returns (uint256);
    function applySignedPnl(uint256 principal, int256 pnl) external pure returns (uint256 equity, bool insolvent);
    function mulDiv(uint256 x, uint256 y, uint256 denominator, bool roundUp) external pure returns (uint256);
}
