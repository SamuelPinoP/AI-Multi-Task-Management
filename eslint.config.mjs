import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Two siblings with the same key, such as `key={task.id}` on two components side by side: React may
    // drop or repeat one of them. It says so only in development, never in CI's production e2e run (#653).
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    rules: {
      "react/jsx-key": ["error", { warnOnDuplicates: true }],
    },
  },
  {
    // Activity entries are written before the reply (#399): pages refresh as soon as they
    // hear back and must already list the entry. createActivity catches its own errors.
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "UnaryExpression[operator='void'] > CallExpression[callee.name='createActivity']",
          message: "Await createActivity: a page refreshed right after the reply must already list the entry (#399).",
        },
        {
          selector: "ExpressionStatement > CallExpression[callee.name='createActivity']",
          message: "Await createActivity: a page refreshed right after the reply must already list the entry (#399).",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Playwright's output. A run that records traces copies Playwright's bundled
    // trace viewer into the report, which isn't this project's code (#473).
    "playwright-report/**",
    "test-results/**",
    // What wrangler writes while building or running the live-updates Worker (#496).
    "realtime/.wrangler/**",
  ]),
]);

export default eslintConfig;
