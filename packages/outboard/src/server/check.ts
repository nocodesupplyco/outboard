// The gate a publish passes: the corpus must pass the validator before
// a release is published. The corpus is read
// as it stands on the release's branch: the working tree when that branch is
// checked out, else every corpus file the branch holds (the store's tree),
// in memory — the same rules `outboard-data validate` runs, on any runtime.

import { snapshotFiles } from "@nocodesupplyco/outboard-data";
import { countErrors, loadCorpus, validateCorpus, type Finding } from "@nocodesupplyco/outboard-validator";
import type { Corpus } from "./content.js";
import { type RepoStore, workingTreeIs } from "./store.js";
import type { CorpusCheck } from "./types.js";

export type { CorpusCheck } from "./types.js";

const TEXT = /\.(json|md|mdx|markdown|ya?ml)$/;

// A corpus's check, kept by the tree it read and the day: the same
// files check the same way all day, and every release that leaves the
// corpus alone shares the live site's tree.
const kept = new Map<string, CorpusCheck>();
const KEEP = 32;

export async function checkCorpus(store: RepoStore, branch: string, corpus: Corpus, now = new Date()): Promise<CorpusCheck> {
  if (corpus.repoPath === null || (await workingTreeIs(store, branch))) return summarise(validateCorpus(loadCorpus(corpus.root), { now }));
  const repoPath = corpus.repoPath;
  const version = (await store.version?.(branch, repoPath)) ?? null;
  const key = version === null ? null : `${corpus.root}:${version}:${now.toISOString().slice(0, 10)}`;
  const hit = key === null ? undefined : kept.get(key);
  if (hit) return hit;
  const result = await checkFiles(store, branch, corpus, repoPath, now);
  if (key !== null) {
    kept.set(key, result);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  }
  return result;
}

async function checkFiles(store: RepoStore, branch: string, corpus: Corpus, repoPath: string, now: Date): Promise<CorpusCheck> {
  const prefix = repoPath === "" ? "" : `${repoPath}/`;
  const paths = await store.tree(branch, repoPath);
  await store.prefetch?.(branch, paths.filter((p) => TEXT.test(p)));
  const files = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let i = 0; i < paths.length; i += 16) {
    await Promise.all(
      paths.slice(i, i + 16).map(async (path) => {
        // Text is read; any other file (an image) only has to be there.
        if (!TEXT.test(path)) return void files.set(path.slice(prefix.length), "");
        const bytes = await store.read(branch, path);
        if (bytes !== null) files.set(path.slice(prefix.length), decoder.decode(bytes));
      }),
    );
  }
  return summarise(validateCorpus(loadCorpus(corpus.root, snapshotFiles(files)), { now }));
}

function summarise(findings: Finding[]): CorpusCheck {
  const errors = countErrors(findings);
  // Errors first, then words that cite a claim but no longer say its figure: the review lists those.
  const rank = (f: Finding) => (f.severity === "error" ? 0 : f.rule === "claims/stale-figure" ? 1 : 2);
  const sorted = [...findings].sort((a, b) => rank(a) - rank(b));
  return { errors, warnings: findings.length - errors, problems: sorted.slice(0, 20) };
}
