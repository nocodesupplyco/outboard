// The loader (contracts §4): one small script on every page. It loads the
// overlay only for a signed-in browser (`outboard_on=1`), and sends a signed-out
// visitor who opens an Outboard link (`#outboard=<scope>/<n>`) to sign in.
// On a release's preview, a signed-out visitor is sent to sign in too.
// Anonymous visitors load nothing else, and nor does a tab opened from
// Open live site (`#outboard=off`). The base path is wherever this file
// was served from (`<base>/loader.js`), so it needs no configuration.

((w: Window & { __outboardLoader?: number; __outboardProblems?: unknown[]; __outboardSession?: Promise<Response>; __outboardThreads?: Promise<Response> }, d: Document) => {
  if (w.__outboardLoader) return;
  w.__outboardLoader = 1;
  const me = d.currentScript as HTMLScriptElement | null;
  const src = me && me.src;
  const at = /\/loader\.js(\?.*)?$/;
  const base = src && at.test(src) ? src.replace(at, "") : "/outboard";
  const hash = location.hash;
  const here = location.pathname + location.search;
  const off = "#outboard=off";
  // Open live site: this tab shows the site as a visitor sees it,
  // signed in or not, for as long as it stays open.
  try {
    if (hash === off) {
      sessionStorage.setItem("outboard_off", "1");
      history.replaceState(history.state, "", here);
    }
    if (sessionStorage.getItem("outboard_off")) return;
  } catch {
    /* no storage: the hash alone keeps the dock out of this page */
    if (hash === off) return;
  }
  if (/(?:^|;\s*)outboard_on=1(?:;|$)/.test(d.cookie)) {
    // Page problems: from here on, the page's uncaught errors, the
    // files that failed to load and its console.error calls, kept raw and
    // last 50 only. The overlay reads them when someone comments, so the
    // agent sees what went wrong on this load. Signed in only, like the rest.
    const seen: unknown[] = (w.__outboardProblems = []);
    const note = (e: unknown) => {
      if (seen.push(e) > 50) seen.shift();
    };
    w.addEventListener("error", note, true);
    w.addEventListener("unhandledrejection", note);
    const said = console.error;
    console.error = function (this: unknown, ...a: unknown[]) {
      note(a);
      return said.apply(this, a);
    };
    // Signed in: ask for the session while the overlay downloads.
    // And for the comments beside it, not after it answers.
    try {
      const ask = (path: string) => {
        const p = fetch(base + path, { credentials: "same-origin", headers: { Accept: "application/json" } });
        p.catch(() => undefined);
        return p;
      };
      w.__outboardSession = ask("/api/session");
      w.__outboardThreads = ask("/api/threads");
    } catch {
      /* the overlay asks for itself */
    }
    const head = d.head || d.documentElement;
    // The chunks the overlay imports, by their hashes (the build names
    // them): fetched beside it rather than after it.
    for (const hash of "OUTBOARD_OVERLAY_CHUNKS".split(",")) {
      if (!/^[A-Z0-9]{8}$/.test(hash)) continue;
      const l = d.createElement("link");
      l.rel = "modulepreload";
      l.href = `${base}/overlay-${hash}.js`;
      head.appendChild(l);
    }
    const s = d.createElement("script");
    // The overlay by its version: cached for good, a new build a new address.
    s.type = "module";
    s.src = `${base}/overlay.js?v=OUTBOARD_OVERLAY_VERSION`;
    s.setAttribute("data-outboard-base", base);
    head.appendChild(s);
  } else if (/^#outboard=[a-z0-9][a-z0-9-]*\/[1-9][0-9]*$/.test(hash) || (/^1$/.test("OUTBOARD_RELEASE_BUILD") && !navigator.webdriver)) {
    // A release's preview: its build says so, and only the team
    // looks at a release, so a signed-out visitor signs in and comes back
    // to this page. Not a browser a program drives: the agent's pictures.
    location.replace(`${base}?next=${encodeURIComponent(here + hash)}`);
  }
})(window, document);
