import type { MetadataRoute } from "next";

import { getProductEnvironment } from "@/lib/product-environment";

export default function robots(): MetadataRoute.Robots {
  const { indexable, siteUrl } = getProductEnvironment();
  return {
    rules: {
      userAgent: "*",
      ...(indexable ? { allow: "/" } : { disallow: "/" }),
    },
    ...(indexable ? { sitemap: `${siteUrl}/sitemap.xml` } : {}),
  };
}
