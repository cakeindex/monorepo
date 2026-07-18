import { FlatCompat } from "@eslint/eslintrc";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const baseDirectory = dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({ baseDirectory });

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript", "prettier"),
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      ".open-next/**",
      "playwright/.cache/**",
      "playwright-report/**",
      "test-results/**",
      "cloudflare-env.d.ts",
      "next-env.d.ts",
    ],
  },
];

export default eslintConfig;
