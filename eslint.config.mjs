import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Existing desk screens trip these two rules. They are reported, not
    // failed, until those screens are reworked; new code should not add more.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "@next/next/no-assign-module-variable": "warn",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored billing app and its built output: linted in its own project.
    "easy-tally/**",
    "public/easy-tally/**",
    "new tally design /**",
  ]),
]);

export default eslintConfig;
