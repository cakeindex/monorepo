import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: "https://cakeindex.com",
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: "https://cakeindex.com/buy",
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: "https://cakeindex.com/yield",
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: "https://cakeindex.com/governance",
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: "https://cakeindex.com/dividends",
      changeFrequency: "weekly",
      priority: 0.8,
    },
  ];
}
