// A draft's preview, rendered on request: the middleware the Astro
// integration adds to a build of a branch other than the live one. Each page
// renders from the branch's corpus as it is now — read through the store,
// fresh — so a change of words shows on the next load, with no build; the
// build's own copy stands in when the branch can't be read. The page says
// which commit it shows (`<meta name="outboard-content">`), so the overlay
// knows what it has and swaps in only what came after.

import type { MiddlewareHandler } from "astro";
import { type CorpusFiles, snapshotFiles, withCorpus } from "@nocodesupplyco/outboard-data";
import built from "virtual:outboard/corpus";
import plain from "virtual:outboard/options";
import { outboard } from "./instance.js";

const basePath = plain.basePath ?? "/outboard";
let fallback: CorpusFiles | null = null;

export const onRequest: MiddlewareHandler = async (context, next) => {
  const path = context.url.pathname;
  // Outboard's own route and files: nothing of the corpus.
  if (path === basePath || path.startsWith(`${basePath}/`)) return next();
  let draft: { files: CorpusFiles; commit: string } | null = null;
  try {
    draft = await outboard().draftCorpus();
  } catch (error) {
    console.error("[outboard] couldn't read the draft's corpus; showing the build's:", error instanceof Error ? error.message : error);
  }
  const files = draft?.files ?? (fallback ??= snapshotFiles(new Map(Object.entries(built))));
  return withCorpus(files, async () => {
    const res = await next();
    if (!(res.headers.get("content-type") ?? "").includes("text/html")) return res;
    // Rendered whole inside the request's corpus, then marked with what it shows.
    let html = await res.text();
    if (draft) html = html.replace(/<head(\s[^>]*)?>/i, (head) => `${head}<meta name="outboard-content" content="${draft!.commit}">`);
    const headers = new Headers(res.headers);
    headers.set("Cache-Control", "no-store");
    headers.delete("content-length");
    return new Response(html, { status: res.status, statusText: res.statusText, headers });
  });
};
