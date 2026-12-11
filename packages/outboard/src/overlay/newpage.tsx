// The new-page flow, on Outboard's blank canvas: the site's
// shell around an empty body (`<meta name="outboard-new-page">`, served at
// /outboard/new). A composer sits in the middle of the blank space; the
// person describes the page, pastes copy or links a doc, and the request
// goes to the agent queue as a page request on the active release. The
// card then follows the request — queued, working, a question — and the
// moment the page exists at its path the canvas becomes the real page,
// which fills in section by section as the agent commits.

import { u } from "./scale.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Thread } from "../server/types.js";
import { agentName, getApi, navigateTo, openThread, poll } from "./actions.js";
import { useKeyboardInset, usePeople } from "./composer.js";
import { isCompact, useViewport } from "./layers.js";
import { MentionField, type MentionFieldHandle } from "./mention-field.js";
import { onPageChange, onTop, page, pageMeta, requestReposition } from "./page.js";
import { store, useApp } from "./store.js";
import { Robot } from "./ui/icons.js";

/** The path this blank canvas is for, or null on any other page. */
export function newPagePath(doc: Document = page().doc): string | null {
  return doc.querySelector('meta[name="outboard-new-page"]')?.getAttribute("content") ?? null;
}

export function NewPageCanvas() {
  const [path, setPath] = useState(() => newPagePath());
  const signedIn = useApp((s) => !!s.session);
  useEffect(() => onPageChange(() => setPath(newPagePath())), []);
  // Mounted once the session is known, so the card measures itself on its first frame.
  if (!path || !signedIn) return null;
  return <Canvas path={path} />;
}

function Canvas({ path }: { path: string }) {
  const threads = useApp((s) => s.threads);
  const session = useApp((s) => s.session);
  const people = usePeople();
  const viewport = useViewport();
  const compact = isCompact(viewport);
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const field = useRef<MentionFieldHandle>(null);
  // On a phone, the card keeps above the keyboard (virtual-keyboards.md).
  const keyboard = useKeyboardInset(compact);
  const request: Thread | undefined = threads.find((t) => t.request?.kind === "page" && t.page.path === path && !t.resolved);

  // Sit in the middle of the empty body, following it as the page scrolls.
  useLayoutEffect(() => {
    let frame = 0;
    const place = () => {
      frame = 0;
      const el = card.current;
      const main = page().doc.querySelector("[data-outboard-new-page]");
      if (!el || !main) return;
      const r = onTop(main.getBoundingClientRect());
      const w = Math.min(u(560), r.width - u(32), window.innerWidth - u(32));
      const h = el.offsetHeight;
      const centred = Math.max(r.top + u(16), Math.min(r.top + (r.height - h) / 2, r.bottom - h - u(16)));
      const top = keyboard > 0 ? Math.max(u(8), Math.min(centred, window.innerHeight - keyboard - h - u(8))) : centred;
      el.style.width = `${Math.max(u(280), w)}px`;
      el.style.transform = `translate(${Math.round(r.left + (r.width - Math.max(u(280), w)) / 2)}px, ${Math.round(top)}px)`;
      el.style.visibility = "";
      requestReposition();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    const { win } = page();
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("outboard-layout", schedule);
    const ro = new ResizeObserver(schedule);
    if (card.current) ro.observe(card.current);
    return () => {
      cancelAnimationFrame(frame);
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("outboard-layout", schedule);
      ro.disconnect();
    };
  }, [request?.id, compact, keyboard]);

  // Once the agent has built the page, the canvas becomes it.
  useEffect(() => {
    if (!request) return;
    let stopped = false;
    const check = async () => {
      try {
        const res = await fetch(path, { headers: { Accept: "text/html" }, cache: "no-store", credentials: "same-origin" });
        if (!stopped && res.ok && /html/i.test(res.headers.get("content-type") ?? "")) navigateTo(path);
      } catch {
        /* not yet */
      }
    };
    void check();
    const t = setInterval(check, 4000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [request?.id, path]);

  useLayoutEffect(() => {
    if (!request) field.current?.focus();
  }, [request]);

  const submit = async () => {
    if (busy || text.trim() === "") return;
    setBusy(true);
    setError(null);
    try {
      const { meta } = pageMeta();
      const body = title.trim() ? `${title.trim()}\n\n${text.trim()}` : text.trim();
      await getApi().createThread({ page: { path, ...(title.trim() ? { title: title.trim() } : {}) }, anchor: null, meta, body, request: { kind: "page" }, scope: store.get().scope });
      await poll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t send the request.");
    } finally {
      setBusy(false);
    }
  };

  if (!session) return null; // never: the parent waits for it
  const agentId = request?.agent?.id ?? session.agents[0]?.id ?? "claude";
  const who = agentName(agentId);
  const state = request?.agent?.state;
  const last = request ? [...request.comments].reverse().find((c) => c.author === agentId && c.kind !== "system") : undefined;

  return (
    <div ref={card} className={`newpage${compact ? " newpage--compact" : ""}`} role="region" aria-label={`New page ${path}`} style={{ visibility: "hidden" }}>
      <div className="newpage__head">
        <span className="newpage__title">New page</span>
        <code className="newpage__path">{path}</code>
      </div>
      {request ? (
        <div className="newpage__status" role="status">
          <span className={`newpage__mark newpage__mark--${state ?? "queued"}`} aria-hidden="true">
            <Robot size={16} />
          </span>
          <div>
            <p className="newpage__line">
              {state === "working" ? `${who} is writing this page.` : state === "question" ? `${who} has a question before writing it.` : state === "done" ? `${who} finished. Opening the page…` : `Waiting for ${who} to pick this up.`}
            </p>
            <p className="newpage__sub">{state === "question" && last ? last.body : "It opens here as soon as the first section is up, and fills in as the rest is written. You can leave and come back."}</p>
            <button type="button" className="btn btn--mini" onClick={() => openThread(request.id)}>
              {state === "question" ? "Answer in thread" : "Open request"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <label className="newpage__label">
            <span className="sr-only">Page title (optional)</span>
            <input className="input newpage__name" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Page title (optional)" maxLength={120} disabled={busy} />
          </label>
          <MentionField
            ref={field}
            value={text}
            onChange={(v) => {
              setText(v);
              setError(null);
            }}
            onSubmit={() => void submit()}
            people={people}
            placeholder="Describe the page: who it’s for and what it should say. Paste copy or a link to a doc."
            label="Describe the page"
            disabled={busy}
            maxRows={compact ? 8 : 14}
            listBelow
          />
          {error && (
            <p className="composer__error" role="alert">
              {error}
            </p>
          )}
          <div className="newpage__foot">
            <p className="newpage__note">{who} writes the content first, then builds the page in the site’s own code{session.release ? `, in the release “${session.release.name}”` : ""}.</p>
            <div className="composer__actions">
              <button type="button" className="btn" onClick={() => history.length > 1 ? history.back() : navigateTo("/")} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn--primary" onClick={() => void submit()} disabled={busy || text.trim() === ""}>
                {busy ? "Sending…" : "Start page"}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
