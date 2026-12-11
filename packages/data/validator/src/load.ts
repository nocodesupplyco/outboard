import type { ZodType } from "zod";
import {
  type ArchetypeDoc,
  type AssetIndex,
  type ClaimsRegistry,
  type ContentDoc,
  type CorpusConfig,
  type ManifestDoc,
  type OverlayDoc,
  type ProposalsDoc,
  type RegistryDoc,
  type RulesDoc,
  type SegmentDoc,
  type SurfaceDoc,
  type GuideDoc,
  type NavDoc,
  NavDocSchema,
  type VoiceDoc,
  type ThemeDoc,
  ArchetypeDocSchema,
  AssetIndexSchema,
  ClaimsRegistrySchema,
  ContentDocSchema,
  CorpusConfigSchema,
  ManifestDocSchema,
  OverlayDocSchema,
  ProposalsDocSchema,
  RegistryDocSchema,
  RulesDocSchema,
  SegmentDocSchema,
  SurfaceDocSchema,
  ThemeDocSchema,
  GuideDocSchema,
  VoiceDocSchema,
} from "@nocodesupplyco/outboard-schema";
import { type CorpusContent, type CorpusFiles, diskFiles, readCorpusContent } from "@nocodesupplyco/outboard-data";
import type { Finding } from "./findings.js";

export interface LoadedPage {
  slug: string;
  content: ContentDoc;
  /** Keyed by overlay file basename (e.g. "seg.enterprise"). */
  overlays: Map<string, OverlayDoc>;
  /** Keyed by manifest file basename (e.g. "baseline", "seg.enterprise"). */
  manifests: Map<string, ManifestDoc>;
}

export interface LoadedCorpus {
  root: string;
  config: CorpusConfig | null;
  claims: ClaimsRegistry | null;
  /** The asset index (assets/assets.json), or null when the corpus has none. */
  assets: AssetIndex | null;
  /** The theme (design/theme.json): the corpus's values for the pairing's variables, or null. */
  theme: ThemeDoc | null;
  registry: RegistryDoc | null;
  /** Whether the corpus opts into the registry layer — the component
   *  registry, manifests, surfaces, segments, archetypes: true
   *  exactly when components/registry.json exists. Without it, page
   *  composition is the frontend's and the rules that make it mandatory
   *  stand down. */
  registryLayer: boolean;
  /** The project's rules (components/rules.json), or null when it has none. */
  rules: RulesDoc | null;
  /** The inbox's filed state (components/proposals.json), or null. */
  proposals: ProposalsDoc | null;
  /** Keyed by file basename (e.g. "convert"). */
  archetypes: Map<string, ArchetypeDoc>;
  /** Keyed by file basename (e.g. "seg.enterprise"). */
  segments: Map<string, SegmentDoc>;
  /** Keyed by file basename (e.g. "web.baseline"). */
  voices: Map<string, VoiceDoc>;
  /** Keyed by file basename (e.g. "audience-freelancers"). */
  guides: Map<string, GuideDoc>;
  /** The navigations (nav/<name>.json), keyed by file basename (e.g. "main"). */
  navs: Map<string, NavDoc>;
  /** Keyed by file basename (e.g. "web"). */
  surfaces: Map<string, SurfaceDoc>;
  /** Keyed by page directory name (slug). */
  pages: Map<string, LoadedPage>;
  /** The content model beyond pages: collections, globals, the
   *  routes manifest — read by @nocodesupplyco/outboard-data, the same reader a site uses. */
  content: CorpusContent;
  /** Findings produced while loading (JSON / schema errors). */
  findings: Finding[];
}

/** Read the corpus at `root` — from disk, or from `files`: a branch's files
 *  read through a store, a test's snapshot. Nothing here touches the disk
 *  but `diskFiles`. */
export function loadCorpus(root: string, files: CorpusFiles = diskFiles(root)): LoadedCorpus {
  const findings: Finding[] = [];
  const isDir = (rel: string) => files.list(rel) !== null;
  /** A file of any kind: named in its folder (an image is never read here). */
  const exists = (rel: string) => {
    const slash = rel.lastIndexOf("/");
    return (files.list(slash < 0 ? "" : rel.slice(0, slash)) ?? []).includes(rel.slice(slash + 1));
  };
  const jsonBasenames = (dir: string): string[] =>
    (files.list(dir) ?? [])
      .filter((f: string) => f.endsWith(".json") && !isDir(`${dir}/${f}`))
      .map((f: string) => f.slice(0, -".json".length))
      .sort();

  function readDoc<T>(schema: ZodType<T>, ...segments: string[]): T | null {
    const rel = segments.join("/");
    const text = files.read(rel);
    if (text === null) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      findings.push({
        severity: "error",
        rule: "schema/parse",
        file: rel,
        message: `invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
      return null;
    }
    const result = schema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) {
        findings.push({
          severity: "error",
          rule: "schema/parse",
          file: rel,
          path: issue.path.map(String).join(".") || undefined,
          message: issue.message,
        });
      }
      return null;
    }
    return result.data;
  }

  const config = readDoc(CorpusConfigSchema, "corpus.config.json");
  if (config === null && files.read("corpus.config.json") === null) {
    findings.push({
      severity: "error",
      rule: "config/missing",
      file: "corpus.config.json",
      message: "corpus.config.json is required at the corpus root",
    });
  }

  const claims = readDoc(ClaimsRegistrySchema, "claims", "claims.json");
  const assets = readDoc(AssetIndexSchema, "assets", "assets.json");
  const theme = readDoc(ThemeDocSchema, "design", "theme.json");
  // An asset that names a file is a file: the index is the one place a
  // missing one is caught before a site ships a broken image.
  for (const asset of assets?.assets ?? []) {
    if (asset.file !== undefined && !exists(`assets/${asset.file}`)) {
      findings.push({
        severity: "error",
        rule: "assets/file-missing",
        file: "assets/assets.json",
        path: asset.id,
        message: `${asset.id} names assets/${asset.file}, which does not exist`,
      });
    }
  }
  const registry = readDoc(RegistryDocSchema, "components", "registry.json");
  const rules = readDoc(RulesDocSchema, "components", "rules.json");
  const proposals = readDoc(ProposalsDocSchema, "components", "proposals.json");

  const archetypes = new Map<string, ArchetypeDoc>();
  for (const base of jsonBasenames("archetypes")) {
    const doc = readDoc(ArchetypeDocSchema, "archetypes", `${base}.json`);
    if (doc) archetypes.set(base, doc);
  }

  const segments = new Map<string, SegmentDoc>();
  for (const base of jsonBasenames("segments")) {
    const doc = readDoc(SegmentDocSchema, "segments", `${base}.json`);
    if (doc) segments.set(base, doc);
  }

  const voices = new Map<string, VoiceDoc>();
  for (const base of jsonBasenames("voice")) {
    const doc = readDoc(VoiceDocSchema, "voice", `${base}.json`);
    if (doc) voices.set(base, doc);
  }

  // The navigations: the site's chrome, one record per area.
  const navs = new Map<string, NavDoc>();
  for (const base of jsonBasenames("nav")) {
    const doc = readDoc(NavDocSchema, "nav", `${base}.json`);
    if (doc) navs.set(base, doc);
  }

  const guides = new Map<string, GuideDoc>();
  for (const base of jsonBasenames("guides")) {
    const doc = readDoc(GuideDocSchema, "guides", `${base}.json`);
    if (doc) guides.set(base, doc);
  }

  const surfaces = new Map<string, SurfaceDoc>();
  for (const base of jsonBasenames("surfaces")) {
    const doc = readDoc(SurfaceDocSchema, "surfaces", `${base}.json`);
    if (doc) surfaces.set(base, doc);
  }

  const pages = new Map<string, LoadedPage>();
  {
    for (const slug of [...(files.list("pages") ?? [])].sort()) {
      if (!isDir(`pages/${slug}`)) continue;
      const content = readDoc(ContentDocSchema, "pages", slug, "content.json");
      if (!content) {
        if (files.read(`pages/${slug}/content.json`) === null) {
          findings.push({
            severity: "error",
            rule: "content/missing",
            file: `pages/${slug}/content.json`,
            message: "every page directory must contain content.json",
          });
        }
        continue;
      }
      const overlays = new Map<string, OverlayDoc>();
      for (const base of jsonBasenames(`pages/${slug}/overlays`)) {
        const doc = readDoc(OverlayDocSchema, "pages", slug, "overlays", `${base}.json`);
        if (doc) overlays.set(base, doc);
      }
      const manifests = new Map<string, ManifestDoc>();
      for (const base of jsonBasenames(`pages/${slug}/manifests`)) {
        const doc = readDoc(ManifestDocSchema, "pages", slug, "manifests", `${base}.json`);
        if (doc) manifests.set(base, doc);
      }
      pages.set(slug, { slug, content, overlays, manifests });
    }
  }

  // Collections, globals, routes. What validation already loads
  // above (pages, claims, assets, navs) reports its problems once, here.
  const content = readCorpusContent(root, files);
  const ownedHere = /^(pages|claims|assets|nav)\//;
  findings.push(...content.problems.filter((p) => !ownedHere.test(p.file)));
  const registryLayer = files.read("components/registry.json") !== null;

  return { root, config, claims, assets, theme, registry, registryLayer, rules, proposals, archetypes, segments, voices, guides, navs, surfaces, pages, content, findings };
}
