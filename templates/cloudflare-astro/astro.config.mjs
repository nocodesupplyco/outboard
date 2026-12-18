import { defineConfig } from "astro/config";
import outboard from "@nocodesupplyco/outboard/astro";
import cloudflare from "@astrojs/cloudflare";

// Outboard: the route under /outboard and its loader on every page.
export default defineConfig({
  output: "static",
  // Pages are prerendered in Node; Outboard keeps its own session in a cookie.
  adapter: cloudflare({ prerenderEnvironment: "node", imageService: "passthrough" }),
  session: false,
  integrations: [outboard({ defaultBranch: "main", drafts: "on-request" })],
});
