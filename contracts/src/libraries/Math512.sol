// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Full-precision multiplication and division used for ERC-4626 conversions.
/// @dev The algorithm is the public-domain 512-bit mulDiv construction used by OpenZeppelin Math.
library Math512 {
    error MathOverflowedMulDiv();

    enum Rounding {
        Floor,
        Ceil
    }

    /// @notice Full-precision multiplication and division that saturates instead of reverting when
    /// the mathematical quotient cannot fit in a uint256.
    /// @dev Useful for ERC-4626 maximum views, which must not revert for extreme but valid state.
    function saturatingMulDiv(uint256 x, uint256 y, uint256 denominator, Rounding rounding)
        internal
        pure
        returns (uint256 result)
    {
        if (denominator == 0) revert MathOverflowedMulDiv();

        uint256 prod1;
        assembly ("memory-safe") {
            let mm := mulmod(x, y, not(0))
            let prod0 := mul(x, y)
            prod1 := sub(sub(mm, prod0), lt(mm, prod0))
        }
        if (prod1 >= denominator) return type(uint256).max;

        result = mulDiv(x, y, denominator);
        if (rounding == Rounding.Ceil && mulmod(x, y, denominator) != 0) {
            if (result == type(uint256).max) return result;
            unchecked {
                ++result;
            }
        }
    }

    function mulDiv(uint256 x, uint256 y, uint256 denominator, Rounding rounding)
        internal
        pure
        returns (uint256 result)
    {
        result = mulDiv(x, y, denominator);
        if (rounding == Rounding.Ceil && mulmod(x, y, denominator) != 0) {
            if (result == type(uint256).max) revert MathOverflowedMulDiv();
            unchecked {
                ++result;
            }
        }
    }

    function mulDiv(uint256 x, uint256 y, uint256 denominator)
        internal
        pure
        returns (uint256 result)
    {
        unchecked {
            uint256 prod0;
            uint256 prod1;
            assembly ("memory-safe") {
                let mm := mulmod(x, y, not(0))
                prod0 := mul(x, y)
                prod1 := sub(sub(mm, prod0), lt(mm, prod0))
            }

            if (prod1 == 0) return prod0 / denominator;
            if (denominator <= prod1) revert MathOverflowedMulDiv();

            uint256 remainder;
            assembly ("memory-safe") {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }

            uint256 twos = denominator & (0 - denominator);
            assembly ("memory-safe") {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }

            prod0 |= prod1 * twos;

            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;

            result = prod0 * inverse;
        }
    }
}
