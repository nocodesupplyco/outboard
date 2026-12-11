// QA (contracts §7): from the pill's mode menu, or ⌘K. The
// agent checks this page — or every page the active release changed — for
// broken links and images, a missing title or description, images with no
// text alternative, headings, words typed twice and, with a writer model,
// spelling and grammar. Each finding becomes a comment from the agent, so
// it is pinned where it is and worked like any other: fix it, ask @Claude
// to, or resolve it. A check is a one-off action, not a mode to stay in, so
// it opens as a popover above the pill (a sheet on a phone) and closes when
// it's done.

import { useEffect, useRef, useState } from "react";
import { announce, flash, getApi, poll, setSidebar } from "./actions.js";
import { isCompact, useEscape, useOutside, useViewport } from "./layers.js";
import { pagePath } from "./page.js";
import { store, useApp } from "./store.js";
import { Check, Close } from "./ui/icons.js";
import { Portal, usePlacement } from "./ui/primitives.js";

export interface QaReport {
  checked: { path: string; title: string; findings: number; filed: number }[];
  filed: number;
  skipped: string[];
}

/** What QA checks, in the words ⌘K uses. */
export const QA_CHECKS = "broken links and images, missing titles and descriptions, image text, and typos";

/** The sheet's line on what a check looks for, before a session says the site's own. */
const QA_DESCRIPTION = "Checks for broken links and images, missing titles and descriptions, image text, and typos. Each problem becomes a comment.";

/** Show the findings: the sidebar's list, filtered to QA. */
export function showFindings(): void {
  store.set({ view: { kind: "list" }, tab: "open", tagFilter: ["qa"], popover: null });
  setSidebar(true);
}

/** One sentence for what a check found. */
export function qaSummary(report: QaReport): string {
  const found = report.checked.reduce((n, c) => n + c.findings, 0);
  const problems = `${found} problem${found === 1 ? "" : "s"}`;
  if (found === 0) return report.checked.length === 1 ? "Nothing to fix on this page." : `Nothing to fix on ${report.checked.length} pages.`;
  if (report.filed === 0) return `Found ${problems}, already in comments.`;
  return `Found ${problems}. ${found === 1 ? "It’s" : "Each is"} now a comment.`;
}

export function QaPopover({ anchor }: { anchor: React.RefObject<HTMLElement | null> }) {
  const session = useApp((s) => s.session);
  const ref = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const compact = isCompact(useViewport());
  const pos = usePlacement(!compact, anchor, ref, "top", "center", 10);
  const [running, setRunning] = useState<null | "page" | "release">(null);
  const [report, setReport] = useState<QaReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Closing never waits on a check: it keeps running, and its result arrives
  // as comments and a short confirmation (loading.md: let people move on).
  const close = () => {
    store.set({ popover: null });
    anchor.current?.focus({ preventScroll: true });
  };
  useEscape(true, close);
  useOutside([ref, anchor], true, () => store.set({ popover: null }));
  // Focus moves into the popover, to its main action.
  useEffect(() => {
    primary.current?.focus({ preventScroll: true });
  }, []);
  const description = session?.qaDescription ?? QA_DESCRIPTION;
  const release = session?.release && !session.release.published ? session.release : null;

  const run = async (what: "page" | "release") => {
    setRunning(what);
    setError(null);
    setReport(null);
    try {
      const res = await getApi().qa(what === "page" ? { path: pagePath() } : { release: true });
      setReport(res);
      await poll();
      const summary = qaSummary(res);
      announce(summary);
      if (store.get().popover !== "qa") flash(summary);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn’t run the check.";
      setError(message);
      if (store.get().popover !== "qa") flash(message, "problem");
    } finally {
      setRunning(null);
    }
  };

  const found = report?.checked.reduce((n, c) => n + c.findings, 0) ?? 0;
  const showing = !!report && found > 0;
  return (
    <Portal>
      {compact && <div className="sheet-scrim" />}
      <div ref={ref} className={`popover qa${compact ? " bell--sheet" : ""}`} role="dialog" aria-label="QA" aria-busy={!!running} style={compact ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden" }}>
        {compact && <div className="sheet__grabber" aria-hidden="true" />}
        <div className="popover__head">
          <h2 className="popover__title">QA</h2>
          {compact && (
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <Close />
            </button>
          )}
        </div>
        <p className="qa__lede">{description}</p>
        {report && (
          <div className="qa__result" role="status">
            <p className="qa__summary">
              {found === 0 && <Check size={14} />}
              {qaSummary(report)}
            </p>
            {report.checked.length > 1 && (
              <ul className="qa__pages">
                {report.checked.map((c) => (
                  <li key={c.path}>
                    {c.path === "/" ? "Home" : c.path}: {c.findings === 0 ? "nothing to fix" : `${c.findings} problem${c.findings === 1 ? "" : "s"}`}
                  </li>
                ))}
              </ul>
            )}
            {report.skipped.map((s) => (
              <p key={s} className="qa__note">
                {s}
              </p>
            ))}
          </div>
        )}
        {error && (
          <p className="composer__error" role="alert">
            {error}
          </p>
        )}
        <div className="qa__actions">
          {showing && (
            <button ref={primary} type="button" className="btn btn--primary qa__show" onClick={showFindings}>
              Show {found} comment{found === 1 ? "" : "s"}
            </button>
          )}
          <button ref={showing ? undefined : primary} type="button" className={showing ? "btn" : "btn btn--primary"} disabled={!!running} onClick={() => void run("page")}>
            {running === "page" ? "Checking…" : report ? "Check again" : "Check this page"}
          </button>
          {release && (
            <button type="button" className="btn" title={`Check every page “${release.name}” changed`} disabled={!!running} onClick={() => void run("release")}>
              {running === "release" ? "Checking…" : "Check release"}
            </button>
          )}
        </div>
      </div>
    </Portal>
  );
}
