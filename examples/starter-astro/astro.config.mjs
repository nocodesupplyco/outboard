import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import outboard from "@nocodesupplyco/outboard/astro";

// Outboard: the route under /outboard, the loader on every page, and in
// `astro dev` the file and line of each element, so an edit finds its words.
// `root` is Outboard's folder, the one beside this file: named here so it is
// found wherever the site sits in its repository.
export default defineConfig({
  integrations: [outboard({ root: fileURLToPath(new URL("./outboard", import.meta.url)) })],
});
