# Security

Outboard signs people in, holds a token for the site's repository, and
lets agents commit. A flaw in any of that matters, so please report it
privately.

## Reporting a problem

Use GitHub's private vulnerability reporting, the only contact for
security reports:

**https://github.com/nocodesupplyco/outboard/security/advisories/new**

The same form is under this repository's Security tab, as **Report a
vulnerability**. It opens a report only the maintainers can read. Please
do not open a public issue, discussion or pull request for it.

What to include:

- What you found, and what someone could do with it.
- The steps to reproduce it. A proof of concept helps.
- The version of `@nocodesupplyco/outboard`, and how the site runs it:
  Astro, Next.js, `serve`, or a Cloudflare Worker; on the local checkout
  or the GitHub store.
- Anything that narrows it: a role, a setting, a host.

What to expect:

- A maintainer reads the report and replies in it. Outboard is maintained
  by a small team, so we don't promise a time, but a security report is
  read before anything else.
- We tell you whether we can reproduce it and what we plan to do, and keep
  the report updated until a fix is published.
- The fix ships in a new version with a published advisory. You are
  credited in it unless you ask otherwise.
- Please give us the chance to publish a fix before you write about it.

## What counts

- Signing in as someone else, or keeping a session after sign-out.
- Reading or changing what a person's role does not allow.
- The API, the overlay or an MCP tool returning a token, a key or a secret.
- An agent run writing outside what its request allows, or running code a
  visitor supplied.
- Anything a signed-out visitor can make Outboard do.

## What Outboard promises

- The API never returns a stored secret, a provider key or another person's token.
- Roles are enforced on the server, never only in the overlay.
- An emailed sign-in link works for 15 minutes; one an admin copies works
  for 7 days or until its person saves a passkey. A session ends on
  sign-out.
- A signed-out browser loads none of the overlay.

## Supported versions

Outboard is at 0.x. Fixes land on the main branch and in the latest
published version; earlier versions are not patched.
