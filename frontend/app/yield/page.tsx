import type { Metadata } from "next";
import { Suspense } from "react";

import { AssetUniverse } from "@/components/yield/asset-universe";
import { YieldClient } from "@/components/yield/yield-client";
import { getPublicWeb3Config } from "@/lib/web3/server-config";

export const metadata: Metadata = {
  title: "CAKE Yield · Index Analytics",
  description:
    "Index-level CAKE analytics: vault equity, index value, fee APY, on-chain performance history, and the full five-layer composition.",
};

export default function YieldPage() {
  const web3 = getPublicWeb3Config();

  return (
    <>
      <YieldClient web3Enabled={web3.status === "enabled"} />
      <Suspense fallback={null}>
        <AssetUniverse />
      </Suspense>
    </>
  );
}
