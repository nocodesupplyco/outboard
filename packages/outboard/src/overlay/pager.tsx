// Step through the active release's pages, from the dock's top in every
// view: the page itself, the Desktop and Mobile previews, and the canvas
// (where a step goes to the next page's tile). Once a release holds two
// pages the arrows and the count take the Draft badge's place, in its
// shape; from a page the release doesn't hold, either arrow enters it.

import { useEffect, useState, type ReactNode } from "react";
import { navigateTo } from "./actions.js";
import { stepFrom, tileId } from "./canvas-layout.js";
import { normalizePath } from "./list.js";
import { onPageChange, pagePath } from "./page.js";
import { useReleasePages } from "./release-pages.js";
import { useApp } from "./store.js";
import { ChevronLeft, ChevronRight } from "./ui/icons.js";

/** The release's pages to step through, in the badge's shape; `children` (the badge itself) when there is nothing to step through or `off`. */
export function PageStepper({ off, children }: { off: boolean; children: ReactNode }) {
  const { pages, on } = useReleasePages();
  const canvas = useApp((s) => s.canvas);
  const [, tick] = useState(0);
  useEffect(() => onPageChange(() => tick((n) => n + 1)), []);
  if (off || !on || pages.length < 2) return <>{children}</>;
  const paths = pages.map((p) => normalizePath(p.path));
  const onCanvas = canvas ? (paths.find((p) => tileId(p) === canvas.active) ?? (canvas.here ? normalizePath(canvas.here) : "")) : null;
  const at = paths.indexOf(onCanvas ?? normalizePath(pagePath()));
  const go = (by: 1 | -1) => {
    const to = pages[stepFrom(at, by, pages.length)];
    if (to) navigateTo(to.path);
  };
  return (
    <span className="state pager" role="group" aria-label="The release’s pages">
      <button type="button" className="pager__btn" aria-label="Previous page in the release" title="Previous page" onClick={() => go(-1)}>
        <ChevronLeft size={12} />
      </button>
      <span className="state__t pager__at" aria-live="polite" aria-label={at < 0 ? `Draft. Not one of the release’s ${pages.length} pages` : `Draft. Page ${at + 1} of ${pages.length}`}>
        {at < 0 ? "–" : at + 1}/{pages.length}
      </span>
      <button type="button" className="pager__btn" aria-label="Next page in the release" title="Next page" onClick={() => go(1)}>
        <ChevronRight size={12} />
      </button>
    </span>
  );
}
