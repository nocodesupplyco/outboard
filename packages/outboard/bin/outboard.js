#!/usr/bin/env node
// A committed shim, so the bin links before the package is built.
import("../dist/node/cli.js").catch((error) => {
  if (error && error.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes("dist/node/cli.js")) {
    console.error("outboard is not built yet: build the @nocodesupplyco/outboard package first.");
    process.exit(1);
  }
  throw error;
});
