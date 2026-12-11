#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { countErrors, formatFinding } from "./findings.js";
import { loadCorpus } from "./load.js";
import { validateCorpus } from "./validate.js";

const USAGE = `Usage: outboard-data validate <corpus-dir> [--now YYYY-MM-DD]

Validates an Outboard corpus directory against the spec's rule set.
Exit code 1 when any error-severity finding exists.`;

export function runCli(argv: string[], log: (line: string) => void = console.log): number {
  const [command, ...rest] = argv;
  if (command !== "validate" || rest.length === 0) {
    log(USAGE);
    return command === "validate" ? 1 : command === undefined || command === "--help" ? 0 : 1;
  }

  let dir: string | null = null;
  let now = new Date();
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === "--now") {
      const value = rest[i + 1];
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        log("--now expects a date like 2026-08-09");
        return 1;
      }
      now = new Date(`${value}T00:00:00.000Z`);
      i += 1;
    } else if (dir === null) {
      dir = arg;
    } else {
      log(USAGE);
      return 1;
    }
  }

  if (dir === null) {
    log(USAGE);
    return 1;
  }
  // A bundler can't know which directory a command line names.
  const root = resolve(/* turbopackIgnore: true */ dir);
  if (!existsSync(root)) {
    log(`✖ no such directory: ${root}`);
    return 1;
  }

  const corpus = loadCorpus(root);
  const findings = validateCorpus(corpus, { now });
  for (const finding of findings) {
    log(formatFinding(finding));
  }

  const errors = countErrors(findings);
  const warnings = findings.length - errors;
  const filesChecked =
    [...corpus.pages.values()].reduce(
      (n, p) => n + 1 + p.overlays.size + p.manifests.size,
      0,
    ) +
    corpus.segments.size +
    corpus.voices.size +
    corpus.surfaces.size +
    (corpus.config ? 1 : 0) +
    (corpus.claims ? 1 : 0) +
    (corpus.registry ? 1 : 0) +
    // The content model beyond pages.
    [...corpus.content.collections.values()].reduce((n, c) => n + (c.name === "pages" ? 0 : c.entries.length + (c.doc ? 1 : 0)), 0) +
    [...corpus.content.globals.values()].filter((g) => g.file.startsWith("globals/")).length +
    (corpus.content.routes ? 1 : 0);

  if (errors > 0) {
    log(`✖ ${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`);
    return 1;
  }
  log(
    `✓ corpus valid — ${filesChecked} files checked${
      warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : ""
    }`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runCli(process.argv.slice(2)));
}
