import { NextRequest, NextResponse } from "next/server";

import {
  BasketPerformanceError,
  isBasketPerformanceRange,
} from "@/lib/hyperliquid/basket-performance";
import { getBasketPerformance } from "@/lib/hyperliquid/basket-performance-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const range = request.nextUrl.searchParams.get("range");
  if (!isBasketPerformanceRange(range)) {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BASKET_RANGE",
          message: "Choose one of 24H, 7D, 1M, 3M, or ALL.",
        },
      },
      { status: 400 },
    );
  }

  try {
    const result = await getBasketPerformance(range);
    return NextResponse.json(result, {
      headers: {
        "Cache-Control":
          range === "24H"
            ? "public, s-maxage=60, stale-while-revalidate=180"
            : "public, s-maxage=300, stale-while-revalidate=900",
      },
    });
  } catch (error) {
    console.error(
      "Basket performance request failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    return NextResponse.json(
      {
        error: {
          code:
            error instanceof BasketPerformanceError
              ? "BASKET_HISTORY_INCOMPLETE"
              : "BASKET_HISTORY_UNAVAILABLE",
          message:
            "Consolidated P&L is temporarily unavailable because complete history for all 10 selected assets could not be verified.",
        },
      },
      { status: 502 },
    );
  }
}
