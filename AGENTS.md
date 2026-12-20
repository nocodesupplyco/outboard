# Working on Outboard

For people and coding agents changing this repository.

## What this is

Outboard is a CMS that runs in a site's own codebase. People sign in at
`/outboard` on the live site, comment on elements, edit in place, and
mention agents. Git is the store: everything Outboard keeps is a file in
the site's `outboard/` folder, and every change is a commit as the person
or agent who made it. A release is a branch, `outboard/<slug>`.

- `packages/outboard`: the product. `src/server` is a Web-standard
  `Request → Response` handler with no framework imports; `src/astro`,
  `src/next`, `src/node` and `src/cloudflare` adapt it; `src/overlay` is
  the app people see (React, in one shadow root); `src/loader` is the small
  script on every page.
- `packages/create-outboard`: `npm create outboard`, the one-step setup.
  It installs the package, runs its `init` and adds the binding to the
  site's own config. No dependencies; published under Outboard's version.
- `templates/*`: the sites behind the deploy buttons, made from the
  starters by `scripts/make-templates.mjs`. Never edit them by hand: change
  the starter or the script, `pnpm build`, and run it.
- `packages/models`: the model the built-in agent writes with, set up
  once. Nothing else reads a provider's key.
- `packages/data/*`: reading and writing structured content kept as files.
  Outboard carries these inside it when it is packed for npm.

## Read first

- `packages/outboard/README.md`: Outboard as built.
- `docs/outboard/contracts.md`: the files, HTTP API, loader and MCP
  tools. When code proves it wrong, change it first, then the code.
- `docs/outboard/design-brief.md`: the rules for anything in the overlay,
  and `docs/outboard/overlay.md`: how it is put together.

## Rules

- **Zero additional services.** A repository and a host. No database, no
  queue of its own, no account anywhere. A model key and an email service
  are optional, and every feature works without them.
- **Minimal dependencies.** Zod, `yaml`, and React inside the overlay only.
  A new dependency needs a reason a reviewer would accept.
- **Persisted formats are plain files in git**, readable and diffable.
- **Nothing changes silently.** Whatever an agent does is a commit under
  its name, with a reply in the thread that asked.
- **Secure as installed.** The API never returns a stored secret, a provider key or another person's token; the
  server enforces roles; an agent's run cannot write `outboard/mods/`.
- **Fast first.** An edit shows at once and saves behind it. The loader
  stays under 1 KB gzipped and loads nothing for a visitor who isn't signed in.
- **The overlay is held to Apple's Human Interface Guidelines**, through
  the design brief: Geist, three type sizes, a 3px unit. Sentence case.
- **Plain words in the app**: a branch is a "draft", a pull request a
  "proposed change", a merge "publish". Say "set up" and "invite".
- TypeScript, strict. Tests sit beside each package in `test/`.
- Never write `npx outboard` in a doc or a message: the bare npm name is
  another package. It is `npx @nocodesupplyco/outboard`.

## Checks

`pnpm build && pnpm typecheck && pnpm test` before a change is proposed.
For anything in the overlay, run `pnpm dev` and look at it, on a phone's
width too.

For anything in the built-in agent (its prompt, its tools, its loop), run
`pnpm eval:agent` with a writer key before and after: about two dozen
requests put to the real model on a small site, each checked in the
files, with the turns, tokens and time each took
(`packages/outboard/evals/`). Add a case when a real request goes badly.
