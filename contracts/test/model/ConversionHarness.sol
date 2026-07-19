// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { FullMath } from "../../src/libraries/FullMath.sol";

contract ConversionHarness {
    uint8 public constant WAD_DECIMALS = 18;
    uint8 public constant MAX_SUPPORTED_DECIMALS = 36;

    error UnsupportedDecimals(uint8 decimals);
    error ConversionOverflow();

    function toWad(uint256 amount, uint8 decimals, bool roundUp) external pure returns (uint256) {
        _checkDecimals(decimals);
        if (decimals == WAD_DECIMALS) return amount;
        if (decimals > WAD_DECIMALS) {
            uint256 divisor = FullMath.pow10(decimals - WAD_DECIMALS);
            return roundUp ? FullMath.mulDivUp(amount, 1, divisor) : amount / divisor;
        }

        uint256 multiplier = FullMath.pow10(WAD_DECIMALS - decimals);
        if (amount > type(uint256).max / multiplier) revert ConversionOverflow();
        return amount * multiplier;
    }

    function fromWad(uint256 wadAmount, uint8 decimals, bool roundUp) external pure returns (uint256) {
        _checkDecimals(decimals);
        if (decimals == WAD_DECIMALS) return wadAmount;
        if (decimals < WAD_DECIMALS) {
            uint256 divisor = FullMath.pow10(WAD_DECIMALS - decimals);
            return roundUp ? FullMath.mulDivUp(wadAmount, 1, divisor) : wadAmount / divisor;
        }

        uint256 multiplier = FullMath.pow10(decimals - WAD_DECIMALS);
        if (wadAmount > type(uint256).max / multiplier) revert ConversionOverflow();
        return wadAmount * multiplier;
    }

    /// @notice Converts token units and an 18-decimal price into 18-decimal value.
    function valueWad(uint256 amount, uint8 decimals, uint256 priceWad, bool roundUp) external pure returns (uint256) {
        _checkDecimals(decimals);
        uint256 denominator = FullMath.pow10(decimals);
        return
            roundUp
                ? FullMath.mulDivUp(amount, priceWad, denominator)
                : FullMath.mulDivDown(amount, priceWad, denominator);
    }

    /// @notice Floors negative equity at zero and reports insolvency without signed casts.
    function applySignedPnl(uint256 principal, int256 pnl) external pure returns (uint256 equity, bool insolvent) {
        if (pnl >= 0) {
            uint256 gain = uint256(pnl);
            if (gain > type(uint256).max - principal) revert ConversionOverflow();
            return (principal + gain, false);
        }

        uint256 loss = FullMath.abs(pnl);
        if (loss >= principal) return (0, loss > principal);
        return (principal - loss, false);
    }

    function mulDiv(uint256 x, uint256 y, uint256 denominator, bool roundUp) external pure returns (uint256) {
        return roundUp ? FullMath.mulDivUp(x, y, denominator) : FullMath.mulDivDown(x, y, denominator);
    }

    function _checkDecimals(uint8 decimals) private pure {
        if (decimals > MAX_SUPPORTED_DECIMALS) revert UnsupportedDecimals(decimals);
    }
}
