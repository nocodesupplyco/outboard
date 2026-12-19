// Outboard's version, as package.json gives it (test/version.test.ts keeps the
// two the same): a constant, so every runtime — Node, a Worker, a built
// Astro server — reads it without reading a file.
export const VERSION = "0.1.10";
