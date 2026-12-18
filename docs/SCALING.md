# Scaling an Outboard site

Outboard keeps everything in the site's own repository: the pages, the
corpus, Outboard's threads, users, releases and settings. No database, no
service. This page says how far that goes, what Outboard does to keep it
fast, and where a site that outgrows it would plug in something else.
Update the numbers when they're measured again.

**The short version.** A site with a few thousand pages and posts fits
comfortably in one repository. The content is not what strains first.
Outboard's own traffic is: pictures in comments, and how many commits an
hour GitHub will take. A database earns its place only for runtime
queries over tens of thousands of records, content written by the
public, or edit traffic beyond about 100 commits an hour.

## The limits, against a site of ~3,000 pages

| What | A ~3,000-page site | The limit | Verdict |
|---|---|---|---|
| Corpus text (JSON, Markdown) | ~15 KB each, ~45 MB raw, ~10 MB packed | GitHub suggests repositories under 1 GB, strongly under 5 GB | Years of room |
| Files in the repository | a few thousand | A recursive tree listing truncates at 100,000 entries or 7 MB; the hosted store then walks subtrees | Fine |
| One file | kilobytes | 50 MB warning, 100 MB refused | Outboard caps a screenshot at 2 MB and an attachment at 10 MB (20 MB a comment) |
| Pictures in comments | ~200 KB a screenshot | Never compress; stay in history | **The growth to watch**: ten a day is ~0.7 GB a year |
| Hosted writes | 3 GitHub writes a commit (tree, commit, ref), +1 per picture | 80 writes a minute, 500 an hour per token (GitHub's secondary limit) | **~150 commits an hour** across the site |
| Hosted reads | text batched 100 files a GraphQL query; repeat reads by ETag | 5,000 requests an hour per token (more for an App) | Fine |
| Builds | rendering, not git; hosts clone shallow | — | Outboard's files skip the build with watch paths; drafts render on request |

## What Outboard does about it

- **Reads by content id.** `RepoStore.ids()` names every file
  under a folder by its git blob sha. Outboard keeps what it read and
  parsed by that id, so a draft's corpus reads only the files the draft
  changed and shares the rest with the live site and other drafts, and
  the inbox re-reads only the thread that changed. A cold start reads
  everything once, a hundred files a round trip.
- **Waiting commits land together.** Hosted writes are
  serialised; when several by the same person wait behind one in flight
  for the same branch, they go out as one commit. A quiet site never
  waits, and a busy one spends fewer of GitHub's writes.
- **A rate limit says so.** When GitHub asks Outboard to slow down, a
  short pause is waited out once; a longer one answers 503 with
  `Retry-After` and "try again in N minutes", nothing half-saved.
- **Outboard's files don't rebuild the site.** Point the host's build watch
  paths away from `outboard/`; comments then land without a
  deploy. Without that, a comment outside a release is a commit to the
  live branch and the host builds for it. On Cloudflare,
  `deploy cloudflare --builds` sets the watch paths. On Netlify it is
  `ignore` under `[build]` in `netlify.toml`, and on Vercel
  `ignoreCommand` in `vercel.json`: `doctor` says when either is missing
  and gives the command, which skips a build when every changed file is
  Outboard's own (the site's content in `outboard/content/` still builds).
- **Pictures are capped and typed** (WebP or PNG, 2 MB; attachments
  10 MB, six a comment). Nothing Outboard writes can approach GitHub's file
  limit.

Resolved threads stay where they are. Reading by id means a resolved
thread is parsed once and never re-read, so archiving them would add a
step and a second place to look for no gain.

## When to reach for more

Move some of it out of the repository when any of these hold:

1. The site needs live filtering, sorting or paging over 10,000+
   records: search, faceted listings, member content.
2. People outside the team write content: public comments, profiles,
   submissions.
3. Edits run past about 100 commits an hour, or many people write the
   same file at once.
4. Outboard's pictures pass a gigabyte or so and clones slow down.

A marketing site with a blog meets none of these. Only the fourth is
something Outboard reaches by itself, and it's Outboard's chatter, not the
content.

## Where something else plugs in

Outboard has two seams, and both are already used by more than one backend.

### Content: `CorpusFiles` (Outboard Data)

Every corpus read goes through `CorpusFiles`
(`packages/data/core/src/read.ts`): read a file's text, list a folder.
Disk (`diskFiles`), a branch read through git, and test fixtures
(`snapshotFiles`) plug in today. Content kept somewhere else reaches a
site the same way:

- **Export at build time.** A script writes the external records as
  corpus files (one Markdown or JSON entry each) before `astro build`.
  Nothing in Outboard changes, and the validator still gates the result.
  This is the recommended route.
- **Read at request time.** Fetch the records, shape them as files, and
  pass `openData({ files: snapshotFiles(map) })`. Outboard Data reads a
  corpus whole and synchronously, so this suits a few thousand records,
  not a query engine. A database big enough to need paging is better
  read by the site directly, beside Outboard Data.
- **Or skip the corpus for that content.** A site can render a
  collection from any source. Outboard still takes comments on those pages
  (a pin is on an element, not a field), but editing in place and the
  agent change only what is in the repository.

Outboard writing back to an external CMS is the content editor's planned
CMS adapter, not built yet.

### Outboard: `RepoStore`

Every Outboard read and write goes through `RepoStore`
(`packages/outboard/src/server/store.ts`). Three implementations exist:
local git, the GitHub API (`github.ts`) and memory. The memory store is
the proof that nothing above the interface needs git itself.

The interface speaks git's language because Outboard's model is git's: a
release is a branch, Publish is a merge, Roll back is a three-way apply,
history is a commit log. A database backend implements those as
rows: a branch is a named set of file versions, a merge a three-way
apply of a diff. That is one file of a known shape, not a rewrite.

A new backend is checked by the store contract suite in
`packages/outboard/test/github-store.test.ts`: add it to `backends` and the
same tests run against it. `ids()` is optional; without it every read
falls back to reading by path.

## What isn't built, in the order it would help

1. **A picture store.** Screenshots and attachments behind their own small
   interface, the repository by default, a bucket for a site whose
   history grows too heavy. Only when someone needs it: it is
   infrastructure Outboard otherwise avoids.
2. **The CMS adapter** for Outboard's content editor (above).
