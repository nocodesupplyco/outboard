import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import {
  type Block,
  isClaimRef,
  type ContentDoc,
  type SegmentDoc,
  type TableCell,
  flattenList,
  ClaimsRegistrySchema,
  ContentDocSchema,
  CorpusConfigSchema,
  SegmentDocSchema,
  SurfaceDocSchema,
  VoiceDocSchema,
} from "../src/index.js";

const CORPUS = fileURLToPath(new URL("../../../../fixtures/corpus/", import.meta.url));

function loadJson(...segments: string[]): unknown {
  return JSON.parse(readFileSync(join(CORPUS, ...segments), "utf8"));
}

function jsonFiles(...segments: string[]): string[] {
  if (!existsSync(join(CORPUS, ...segments))) return [];
  return readdirSync(join(CORPUS, ...segments))
    .filter((f) => f.endsWith(".json"))
    .sort();
}

function parseOrThrow<T>(schema: ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(
      `${label} failed to parse:\n${JSON.stringify(result.error.issues, null, 2)}`,
    );
  }
  return result.data;
}

// ---------------------------------------------------------------------------
// Every fixture file parses against its schema
// ---------------------------------------------------------------------------

describe("fixture corpus parses against @nocodesupplyco/outboard-schema", () => {
  it("corpus.config.json", () => {
    parseOrThrow(CorpusConfigSchema, loadJson("corpus.config.json"), "corpus.config.json");
  });

  it("claims/claims.json", () => {
    parseOrThrow(ClaimsRegistrySchema, loadJson("claims", "claims.json"), "claims.json");
  });

  for (const file of jsonFiles("segments")) {
    it(`segments/${file}`, () => {
      parseOrThrow(SegmentDocSchema, loadJson("segments", file), `segments/${file}`);
    });
  }

  for (const file of jsonFiles("voice")) {
    it(`voice/${file}`, () => {
      parseOrThrow(VoiceDocSchema, loadJson("voice", file), `voice/${file}`);
    });
  }

  for (const file of jsonFiles("surfaces")) {
    it(`surfaces/${file}`, () => {
      parseOrThrow(SurfaceDocSchema, loadJson("surfaces", file), `surfaces/${file}`);
    });
  }

  for (const page of readdirSync(join(CORPUS, "pages")).sort()) {
    it(`pages/${page}/content.json`, () => {
      parseOrThrow(ContentDocSchema, loadJson("pages", page, "content.json"), "content.json");
    });
  }
});

// ---------------------------------------------------------------------------
// Fixture integrity — cross-file invariants that make the fixture a
// trustworthy stress test (full contextual validation is the M1 validator)
// ---------------------------------------------------------------------------

function walkBlocks(blocks: Block[], visit: (block: Block) => void): void {
  for (const block of blocks) {
    visit(block);
    if (block.type === "section" || block.type === "item") {
      walkBlocks(block.blocks, visit);
    } else if (block.type === "group") {
      walkBlocks(block.items, visit);
    }
  }
}

function collectClaimRefs(doc: ContentDoc): string[] {
  const refs: string[] = [];
  const fromRuns = (runs: { claimRef?: string }[]) => {
    for (const run of runs) if (run.claimRef) refs.push(run.claimRef);
  };
  walkBlocks(doc.blocks, (block) => {
    if (block.type === "text" || block.type === "quote") fromRuns(block.content);
    if (block.type === "list") flattenList(block.items).forEach(fromRuns);
    if (block.type === "item") for (const value of Object.values(block.attrs ?? {})) if (isClaimRef(value)) refs.push(value.claimRef);
    if (block.type === "quote" && block.claimRef) refs.push(block.claimRef);
  });
  return refs;
}

describe("fixture corpus integrity", () => {
  const content = parseOrThrow<ContentDoc>(
    ContentDocSchema,
    loadJson("pages", "pricing", "content.json"),
    "content.json",
  );
  const claims = parseOrThrow(
    ClaimsRegistrySchema,
    loadJson("claims", "claims.json"),
    "claims.json",
  );
  const segments = jsonFiles("segments").map((f) =>
    parseOrThrow<SegmentDoc>(SegmentDocSchema, loadJson("segments", f), f),
  );

  it("exactly one segment is the baseline", () => {
    expect(segments.filter((s) => s.baseline).map((s) => s.id)).toEqual(["seg.baseline"]);
  });

  it("block ids are unique within the page", () => {
    const seen = new Set<string>();
    walkBlocks(content.blocks, (block) => {
      expect(seen.has(block.id), `duplicate block id: ${block.id}`).toBe(false);
      seen.add(block.id);
    });
  });

  it("every claimRef in content resolves to a registered claim", () => {
    const known = new Set(claims.claims.map((c) => c.id));
    for (const ref of collectClaimRefs(content)) {
      expect(known.has(ref), `unknown claimRef: ${ref}`).toBe(true);
    }
  });
});
