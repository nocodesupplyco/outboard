import { AsyncLocalStorage } from "node:async_hooks";
import type { CorpusFiles } from "./read.js";

// A corpus for one request. A site that renders a page on request,
// such as a draft's preview, reads the draft as it is now rather than the
// files it was built with: the host hands `withCorpus` the corpus's files
// for the request, and every `openData()` inside it (a page's lookups, the
// live loader) reads them. Outside a scope nothing changes: the disk.

const scope = new AsyncLocalStorage<CorpusFiles>();

/** Run `fn` with `files` as the corpus every `openData()` inside it reads. */
export function withCorpus<T>(files: CorpusFiles, fn: () => T): T {
  return scope.run(files, fn);
}

/** The corpus files of the request being handled, when a host set them. */
export function scopedCorpus(): CorpusFiles | undefined {
  return scope.getStore();
}
