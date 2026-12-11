import { fileURLToPath } from "node:url";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";
import { withOutboard } from "@nocodesupplyco/outboard/next";

/** Outboard adds source annotation in `next dev` and keeps itself out of the server bundle. */
export default (phase) => {
  // Outboard's folder is the one beside this file: named for `next dev`, so it is
  // found wherever the site sits in its repository. A deployment keeps the default.
  if (phase === PHASE_DEVELOPMENT_SERVER) process.env.OUTBOARD_ROOT ??= fileURLToPath(new URL("./outboard", import.meta.url));
  // `next dev` leaves AGENTS.md as it is, so starting it never changes a tracked file.
  return withOutboard({ reactStrictMode: true, agentRules: false });
};
