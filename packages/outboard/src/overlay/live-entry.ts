// The instant layer on a page with no overlay: Outboard's own
// screenshots of a draft before its build load this into the build's page
// and show the content changed since, with the swaps every signed-in
// overlay makes (inplace.ts). Built on its own (dist/live.js).

import type { LiveEntry } from "../server/types.js";
import { showSaved } from "./inplace.js";

declare global {
  interface Window {
    __outboardShowLive?: (entries: LiveEntry[]) => boolean;
  }
}

/** True when every change shows; false when some only their build can. */
window.__outboardShowLive = (entries) => {
  let complete = true;
  for (const e of entries) {
    if (e.build || !e.before || !e.after || !showSaved(e.id, e.before, e.after)) complete = false;
  }
  return complete;
};
