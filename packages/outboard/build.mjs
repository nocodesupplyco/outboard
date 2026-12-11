// Build: tsc for the server, Astro and node entry points; esbuild for the two
// browser bundles — the loader (tiny, es2019) and the overlay (React bundled,
// split into ES modules, its CSS inlined as text for the shadow root; no
// global CSS).

import { build, transform } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { internalNames, internalSource, PIECE_FILES } from "./scripts/internal.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");

rmSync(join(here, "dist"), { recursive: true, force: true });
execFileSync(process.execPath, [tsc, "-p", join(here, "tsconfig.json")], { stdio: "inherit" });
// The Workers module's declaration, which the Worker entry's types reference.
writeFileSync(join(here, "dist/cloudflare/workers.d.ts"), readFileSync(join(here, "src/cloudflare/workers.d.ts")));
const cfTypes = join(here, "dist/cloudflare/agent.d.ts");
writeFileSync(cfTypes, `/// <reference path="./workers.d.ts" />\n${readFileSync(cfTypes, "utf8")}`);

await build({
  entryPoints: [join(here, "src/loader/loader.ts")],
  outfile: join(here, "dist/loader.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2019",
  legalComments: "none",
});

// The overlay: ES modules, split. `overlay.js` is the dock, the
// pins and the chat; Settings, the entry editor, the canvas, the device
// preview and Move mode are chunks it imports when their view opens (and
// fetches once the page is idle). A chunk is named by its content's hash,
// so it is cached for good. Its stylesheet is minified before it is
// inlined as text for the shadow root.
const cssText = {
  name: "css-text",
  setup(b) {
    b.onLoad({ filter: /\.css$/ }, async (args) => {
      const { code } = await transform(readFileSync(args.path, "utf8"), { loader: "css", minify: true });
      return { contents: code, loader: "text" };
    });
  },
};
// What an ejected piece may import, kept current with the pieces.
const internalFile = join(here, "src/overlay/internal.ts");
if (readFileSync(internalFile, "utf8") !== internalSource()) writeFileSync(internalFile, internalSource());
const overlayBuild = await build({
  entryPoints: { overlay: join(here, "src/overlay/index.tsx") },
  outdir: join(here, "dist"),
  bundle: true,
  splitting: true,
  minify: true,
  format: "esm",
  target: "es2020",
  entryNames: "[name]",
  chunkNames: "overlay-[hash]",
  jsx: "automatic",
  plugins: [cssText],
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "none",
  metafile: true,
});

// The screenshot rasteriser: its own file, loaded only when someone comments.
await build({
  entryPoints: [join(here, "src/overlay/capture-entry.ts")],
  outfile: join(here, "dist/capture.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  legalComments: "none",
});

// The instant layer for a page with no overlay: Outboard's own screenshots of a draft before its build.
await build({
  entryPoints: [join(here, "src/overlay/live-entry.ts")],
  outfile: join(here, "dist/live.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  legalComments: "none",
});

// Eject: the source of each piece a site can take into its repository,
// and the names an ejected copy may import from the overlay's other modules.
for (const file of PIECE_FILES) {
  mkdirSync(dirname(join(here, "dist/eject", file)), { recursive: true });
  copyFileSync(join(here, "src", file), join(here, "dist/eject", file));
}
writeFileSync(join(here, "dist/eject/internal.json"), `${JSON.stringify(Object.fromEntries(internalNames()))}\n`);

const gz = (file) => gzipSync(readFileSync(join(here, "dist", file))).length;
const size = (file) => statSync(join(here, "dist", file)).size;
// What a signed-in page loads first: overlay.js and the chunks it imports
// statically, however deep. The loader names them, so the browser fetches
// them beside overlay.js rather than one after another.
const outputs = overlayBuild.metafile.outputs;
const name = (out) => out.replace(/^.*\//, "");
const firstLoad = new Set();
const walk = (out) => {
  if (firstLoad.has(out)) return;
  firstLoad.add(out);
  for (const i of outputs[out].imports) if (i.kind === "import-statement") walk(i.path);
};
walk(Object.keys(outputs).find((o) => name(o) === "overlay.js"));
const first = [...firstLoad].map(name);
const lazy = Object.keys(outputs).map(name).filter((n) => n.endsWith(".js") && !first.includes(n));
const loaderFile = join(here, "dist/loader.js");
writeFileSync(loaderFile, readFileSync(loaderFile, "utf8").replace("OUTBOARD_OVERLAY_CHUNKS", first.filter((n) => n !== "overlay.js").map((n) => n.slice(8, -3)).join(",")));
const loaderBytes = statSync(loaderFile).size;
const sum = (files, f) => files.reduce((n, file) => n + f(file), 0);
console.log(`loader.js  ${loaderBytes} B`);
console.log(`overlay    ${sum(first, size)} B (${sum(first, gz)} B gzipped) on first load: ${first.join(", ")}`);
console.log(`           ${sum(lazy, size)} B (${sum(lazy, gz)} B gzipped) in ${lazy.length} chunks loaded when their views open`);
console.log(`capture.js ${size("capture.js")} B (${gz("capture.js")} B gzipped, lazy)`);
console.log(`live.js    ${size("live.js")} B (${gz("live.js")} B gzipped, screenshots only)`);
if (loaderBytes >= 1536) {
  console.error(`loader.js is ${loaderBytes} B; the budget is under 1.5 KB.`);
  process.exit(1);
}
