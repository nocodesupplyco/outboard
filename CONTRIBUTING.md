# Contributing to Outboard

Thanks for helping. Outboard is small on purpose, so the most useful
contributions are bug reports with steps, fixes with a test, and docs that
were wrong or missing when you needed them.

## Before you write code

- **A bug:** open an issue from the bug report template, with what you did, what you expected and what
  happened. Say which setup you are on (Astro, Next.js, plain HTML, or
  `serve --proxy`) and whether the site is local or hosted.
- **A feature:** open an issue first. Outboard needs a repository and a
  host and nothing else, and a feature that adds a service, a database or
  a required account will not be merged. Many ideas fit better as a mod
  (`outboard/mods/`) than as a change to Outboard itself.
- **A security problem:** do not open an issue. See
  [`SECURITY.md`](SECURITY.md).

## Set up

Node 20 or later, and pnpm.

```sh
pnpm install
pnpm build
pnpm dev          # the Astro starter, with Outboard at /outboard
```

Sign in as `cobie@example.com`. On your own machine the sign-in link
shows on the page.

To work on one package:

```sh
pnpm --filter @nocodesupplyco/outboard build
pnpm --filter @nocodesupplyco/outboard test
pnpm --filter @nocodesupplyco/outboard typecheck
```

[`docs/outboard/overlay.md`](docs/outboard/overlay.md) describes how the
overlay is put together and why (its modules, screenshots, split mode, the
canvas), and how the package is packed for npm.

## Make the change

[`AGENTS.md`](AGENTS.md) has the rules a change is held to. They apply to
people and to coding agents alike. The short version:

- Read `docs/outboard/contracts.md` before changing a file format, a route
  or an MCP tool. If the contract is wrong, change it in the same pull
  request.
- Read `docs/outboard/design-brief.md` and `docs/outboard/overlay.md`
  before changing anything in the overlay.
- A change people will notice gets a line in `CHANGELOG.md`.
- Add or change a test with the code. A fix comes with the test that
  would have caught it.
- No new dependency without a reason a reviewer would accept.

Before you open the pull request:

```sh
pnpm build
pnpm test
pnpm typecheck
```

## The pull request

- One change per pull request, described in plain words: what it does and
  why, and how you checked it.
- A screenshot for anything that changes what people see, on a phone
  width as well as a desktop one.
- By contributing you agree that your work is released under the
  repository's MIT licence.
