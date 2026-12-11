// The site's one Outboard, shared by the route the integration injects and,
// on a Cloudflare Worker, the agent queue's consumer.

import plain from "virtual:outboard/options";
import { cloudflareOptions } from "../cloudflare/index.js";
import { createOutboard, type Outboard, type OutboardOptions } from "../server/index.js";

const OPTIONS_KEY = Symbol.for("outboard.options");
let instance: Outboard | null = null;

export function outboard(): Outboard {
  // Same-process dev hands over the full options (a store, a mailer…).
  const live = (globalThis as Record<symbol, unknown>)[OPTIONS_KEY] as OutboardOptions | undefined;
  instance ??= createOutboard({ ...cloudflareOptions(), ...(plain as OutboardOptions), ...(live ?? {}) });
  return instance;
}
