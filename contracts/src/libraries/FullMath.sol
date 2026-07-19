// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Full-precision multiplication and division for ERC-4626 conversion math.
/// @dev Based on Remco Bloemen's 512-bit mulDiv algorithm, also used by OpenZeppelin Math.
library FullMath {
    enum Rounding {
        Floor,
        Ceil
    }

    error MulDivOverflow();
    error DivisionByZero();
    error ScaleOverflow();
    error UnsupportedDecimals(uint8 decimals);

    function mulDiv(uint256 x, uint256 y, uint256 denominator, Rounding rounding)
        internal
        pure
        returns (uint256 result)
    {
        result = mulDiv(x, y, denominator);
        if (rounding == Rounding.Ceil && mulmod(x, y, denominator) != 0) {
            if (result == type(uint256).max) revert MulDivOverflow();
            unchecked {
                ++result;
            }
        }
    }

    /// @dev Calculates floor(x * y / denominator) with full 512-bit intermediate precision.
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

            if (prod1 == 0) {
                if (denominator == 0) revert DivisionByZero();
                return prod0 / denominator;
            }

            // The result is at least 2^256 in this case, or the divisor is zero.
            if (denominator <= prod1) revert MulDivOverflow();

            uint256 remainder;
            assembly ("memory-safe") {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }

            // Factor powers of two out of denominator and shift the 512-bit product right.
            uint256 twos = denominator & (0 - denominator);
            assembly ("memory-safe") {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }
            prod0 |= prod1 * twos;

            // Newton-Raphson modular inverse. Each step doubles the correct bits.
            uint256 inverse = (3 * denominator) ^ 2;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;
            inverse *= 2 - denominator * inverse;

            result = prod0 * inverse;
            return result;
        }
    }

    function mulDivDown(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        return mulDiv(x, y, denominator, false);
    }

    function mulDivUp(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        return mulDiv(x, y, denominator, true);
    }

    function mulDiv(uint256 x, uint256 y, uint256 denominator, bool roundUp) internal pure returns (uint256 result) {
        if (denominator == 0) revert DivisionByZero();
        uint256 roundingRemainder = mulmod(x, y, denominator);

        uint256 prod0;
        uint256 prod1;
        assembly ("memory-safe") {
            let mm := mulmod(x, y, not(0))
            prod0 := mul(x, y)
            prod1 := sub(sub(mm, prod0), lt(mm, prod0))
        }

        if (prod1 == 0) {
            result = prod0 / denominator;
        } else {
            if (denominator <= prod1) revert MulDivOverflow();

            uint256 remainder;
            assembly ("memory-safe") {
                remainder := mulmod(x, y, denominator)
                prod1 := sub(prod1, gt(remainder, prod0))
                prod0 := sub(prod0, remainder)
            }

            uint256 twos = denominator & (~denominator + 1);
            assembly ("memory-safe") {
                denominator := div(denominator, twos)
                prod0 := div(prod0, twos)
                twos := add(div(sub(0, twos), twos), 1)
            }
            unchecked {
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

        if (roundUp && roundingRemainder != 0) {
            if (result == type(uint256).max) revert MulDivOverflow();
            unchecked {
                ++result;
            }
        }
    }

    function pow10(uint8 exponent) internal pure returns (uint256 result) {
        if (exponent > 77) revert UnsupportedDecimals(exponent);
        result = 1;
        for (uint8 i; i < exponent; ++i) {
            result *= 10;
        }
    }

    function abs(int256 value) internal pure returns (uint256) {
        unchecked {
            return value < 0 ? uint256(-(value + 1)) + 1 : uint256(value);
        }
    }
}
