import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The agent's evals (evals/agent.eval.ts): real model calls, so apart from the tests.
export default defineConfig({
  resolve: { alias: { "cloudflare:workers": fileURLToPath(new URL("./test/stubs/cloudflare-workers.ts", import.meta.url)) } },
  test: {
    include: ["evals/**/*.eval.ts"],
    testTimeout: 15 * 60_000,
    hookTimeout: 60_000,
    maxConcurrency: 4,
    passWithNoTests: true,
  },
});
