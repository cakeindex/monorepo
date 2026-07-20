import type { MetadataRoute } from "next";

import { getProductEnvironment } from "@/lib/product-environment";

export default function sitemap(): MetadataRoute.Sitemap {
  const { siteUrl } = getProductEnvironment();
  return [
    {
      url: siteUrl,
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: `${siteUrl}/buy`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${siteUrl}/yield`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${siteUrl}/governance`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${siteUrl}/dividends`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
  ];
}
