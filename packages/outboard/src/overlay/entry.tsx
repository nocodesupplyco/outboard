// The entry editor (contracts §6): an entry, global, claim or asset in
// the content panel — a page as a document (title, description, a Markdown
// body in the block editor), other entries as their fields. Its own chunk,
// loaded when an entry opens; the reads it shows are content.tsx's,
// so a press in the navigator starts one before this chunk is even here.

import { useEffect, useMemo, useRef, useState } from "react";
import type { EntryDoc, EntryView, IndexItem } from "../server/types.js";
import { announce, awaitBuild, firstAgentName, flash, getApi, noteShown, openPage, postMessage, previewElsewhere, setUnsaved, typingAt } from "./actions.js";
import { mergeDocs } from "./merge.js";
import { Face } from "./face.js";
import { showSaved } from "./inplace.js";
import { ApiError } from "./api.js";
import { useEscape, useScrollEdges } from "./layers.js";
import { page, pagePath, samePage } from "./page.js";
import { store, useApp } from "./store.js";
import { ChevronDown, ChevronLeft, ImageIcon, Plus } from "./ui/icons.js";
import { useIndex } from "./index-cache.js";
import { Loading, Menu, type MenuItem, Tip } from "./ui/primitives.js";
import { BlockEditor } from "./editor/BlockEditor.js";
import { keepEntry, keptEntry, opening, readEntry } from "./content.js";
import { AutoText, Fields } from "./fields.js";

// Pictures uploaded here since the index was read: pickable at once.
const uploaded: IndexItem[] = [];

/** The corpus's assets, from the site's index: for the share-image picker. */
function useAssets(extra = 0): IndexItem[] {
  const index = useIndex();
  return useMemo(() => {
    const known = index?.corpus?.items.filter((i) => i.kind === "asset") ?? [];
    return [...known, ...uploaded.filter((u) => !known.some((k) => k.id === u.id))];
  }, [index, extra]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Asset ids to the URLs they're served at, from the site's index, for images in the editor. */
function useAssetUrl(): ((id: string) => string | null) | undefined {
  const index = useIndex();
  return useMemo(() => {
    const assets = index?.corpus?.items.filter((i) => i.kind === "asset");
    if (!assets?.length) return undefined;
    const urls = new Map(assets.map((a) => [a.id, a.detail ?? null]));
    return (id: string) => urls.get(id) ?? null;
  }, [index]);
}

// ---------------------------------------------------------------- editor

function sameDoc(a: EntryDoc, b: EntryDoc): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** “The title”, “The title and “Our plans…””: the parts both people changed. */
function listed(parts: string[]): string {
  const [first, ...rest] = parts;
  if (!first) return "Something";
  const tail = rest.map((p) => (p.startsWith("“") ? p : p.charAt(0).toLowerCase() + p.slice(1)));
  return tail.length === 0 ? first : `${[first, ...tail.slice(0, -1)].join(", ")} and ${tail[tail.length - 1]}`;
}

function kindLabel(e: EntryView): string {
  if (e.id.startsWith("page:")) return "Page settings";
  if (e.itemKind === "claim") return "Claim";
  if (e.itemKind === "asset") return "Asset";
  if (e.itemKind === "global") return "Site-wide content";
  const collection = e.id.split("/")[0]!;
  return collection === "pages" ? "Page content" : collection.charAt(0).toUpperCase() + collection.slice(1);
}

export function EntryEditor({ id }: { id: string }) {
  const session = useApp((s) => s.session);
  const agent = session?.agents[0];
  const kept = useApp((s) => s.unsaved[id]);
  const [entry, setEntry] = useState<EntryView | null>(null);
  const [doc, setDoc] = useState<EntryDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const first = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);

  const load = async (discard = false) => {
    setError(null);
    setConflict(false);
    if (discard) setUnsaved(id, null);
    // What was read before shows at once, edits kept on top; the read
    // behind it replaces it only where nothing was typed since.
    const shown = discard ? null : keptEntry(id);
    if (shown) {
      const mine = store.get().unsaved[id];
      setEntry(shown);
      setDoc(mine ? mine.doc : shown.doc);
    }
    try {
      const e = await readEntry(id);
      setEntry(e);
      const mine = discard ? undefined : store.get().unsaved[id];
      setDoc(mine ? mine.doc : e.doc);
      // Edits kept from before, on a file that changed since: put together
      // with the newer file where they touch different parts.
      if (mine && mine.version !== e.version) {
        const merged = mine.base ? mergeDocs(mine.base, mine.doc, e.doc) : null;
        if (merged && "doc" in merged) {
          setDoc(merged.doc);
          setUnsaved(id, sameDoc(merged.doc, e.doc) ? null : { version: e.version, doc: merged.doc, base: e.doc });
        } else {
          setConflict(true);
          setError(merged ? `${listed(merged.conflicts)} changed here since you started editing. Your unsaved edits are still here; load the new version to start again from it.` : "This changed since you started editing. Your unsaved edits are still here; load the new version to start again from it.");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t open this entry.");
    }
  };
  useEffect(() => {
    setEntry(null);
    setDoc(null);
    void load();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Others with this entry open: named in the editor, and they see this one too.
  const me = session?.user.handle ?? null;
  const scope = useApp((s) => s.scope);
  const others = useApp((s) => s.present).filter((p) => p.handle !== me && p.scope === scope && (p.where?.entry === id || !!p.where?.field?.startsWith(`${id}#`)));
  useEffect(() => {
    typingAt({ entry: id });
    return () => typingAt(null);
  }, [id]);

  // A teammate's save shows here while nothing is typed: when the
  // page's live layer sees this entry change, and when someone leaves it.
  const idle = useRef(() => {});
  idle.current = () => {
    if (!entry || saving || (doc && !sameDoc(entry.doc, doc))) return;
    void getApi()
      .entry(id)
      .then((fresh) => {
        const now = latest.current;
        if (fresh.version === entry.version || (now && !sameDoc(entry.doc, now))) return;
        keepEntry(fresh);
        setEntry(fresh);
        setDoc(fresh.doc);
        latest.current = fresh.doc;
        announce("Updated with a teammate’s save.");
      })
      .catch(() => undefined);
  };
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string[]>).detail.includes(id)) idle.current();
    };
    window.addEventListener("outboard-entries", on);
    return () => window.removeEventListener("outboard-entries", on);
  }, [id]);
  const othersKey = others.map((p) => p.handle).join(",");
  const othersWas = useRef(othersKey);
  useEffect(() => {
    // Someone stopped editing here: what they saved may be newer than what shows.
    const left = othersWas.current.split(",").some((h) => h && !othersKey.split(",").includes(h));
    othersWas.current = othersKey;
    if (left) idle.current();
  }, [othersKey]);

  // The latest words, for a save in the same event as the last keystroke (the editor sends on ⌘S).
  const latest = useRef<EntryDoc | null>(null);
  latest.current = doc;
  const dirty = !!(entry && doc && !sameDoc(entry.doc, doc));
  const change = (next: EntryDoc) => {
    latest.current = next;
    setDoc(next);
    if (entry) setUnsaved(id, sameDoc(entry.doc, next) ? null : { version: kept?.version ?? entry.version, doc: next, ...(kept ? (kept.base ? { base: kept.base } : {}) : { base: entry.doc }) });
  };
  // Leaving keeps the words (the store holds them), so Back and Escape never ask.
  const back = () => store.set({ view: { kind: "content" } });
  useEscape(true, back);

  const release = session?.release?.name;
  const where = release ? `the release “${release}”` : "the live site";

  const save = async () => {
    const doc = latest.current;
    if (!entry || !doc || sameDoc(entry.doc, doc) || saving) return;
    setSaving(true);
    setError(null);
    // On the page at once, before the commit lands, where the page can show it
    // word for word; otherwise once its build is live. Publish
    // waits for that build either way.
    const before = entry.doc;
    const shown = !previewElsewhere() && showSaved(entry.id, before, doc);
    try {
      let next: EntryView;
      try {
        next = await getApi().saveEntry(entry.id, kept?.version ?? entry.version, doc);
      } catch (err) {
        // A teammate saved first: their save and this one put
        // together, part by part, and saved over theirs; refused only where
        // both changed the same part.
        const base = kept ? kept.base : entry.doc;
        if (!(err instanceof ApiError && err.status === 409) || !base) throw err;
        const fresh = await getApi().entry(entry.id);
        const merged = mergeDocs(base, doc, fresh.doc);
        if (!("doc" in merged)) throw new ApiError(409, `${listed(merged.conflicts)} changed since you started editing. Load the new version, then make your change again.`);
        keepEntry(fresh);
        next = await getApi().saveEntry(fresh.id, fresh.version, merged.doc);
        if (shown) showSaved(entry.id, doc, merged.doc);
        announce("Merged with a teammate’s save.");
      }
      keepEntry(next);
      setEntry(next);
      // The fields stay live while it commits: words typed since the
      // save started stay, unsaved, on top of what it saved.
      const now = latest.current;
      const typed = now && now !== doc && !sameDoc(now, doc) && !sameDoc(now, next.doc) ? now : null;
      setUnsaved(id, typed ? { version: next.version, doc: typed, base: next.doc } : null);
      if (!typed) {
        latest.current = next.doc;
        setDoc(next.doc);
      }
      if (shown) noteShown(entry.id, next.doc);
      flash(`Saved to ${where}`);
      announce(`${next.title} saved to ${where}.`);
      awaitBuild(shown);
      // A new path is content and code: the words save now, and the agent
      // moves whatever serves the page there.
      const from = before.kind === "page" ? before.path : undefined;
      const to = next.doc.kind === "page" ? next.doc.path : undefined;
      // What Outboard couldn't write into the page's own code goes to the agent, in the release's chat.
      if (next.ask) {
        if (agent) {
          void postMessage(`@${agent.id} ${next.ask}`).catch(() => setError(`Couldn’t ask ${agent.name}. Post it in chat: ${next.ask}`));
          flash(`${agent.name} is saving the rest`, "info");
        } else setError(`Some of this is set in the site’s shared code, which Outboard can’t change without an agent. For a developer: ${next.ask}`);
      }
      if (from && to && from !== to && agent) void postMessage(`@${agent.id} ${next.title} moved from ${from} to ${to} in its page settings. Make sure the site serves it at ${to}, and that ${from} redirects there.`).catch(() => undefined);
    } catch (err) {
      // Not saved: the page goes back to what is saved.
      if (shown) showSaved(entry.id, doc, before);
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      setError(err instanceof Error ? err.message : "Couldn’t save.");
    } finally {
      setSaving(false);
    }
  };

  // A new picture for the asset: shown at once — here and on the
  // page wherever it shows — and committed in the background.
  const [replacing, setReplacing] = useState(false);
  const replace = async (file: File) => {
    if (!entry || entry.doc.kind !== "asset" || replacing) return;
    const was = entry.doc.url;
    const local = URL.createObjectURL(file);
    const swapped = was ? swapImages(was, local) : [];
    const keepAlt = doc?.kind === "asset" ? doc.alt : "";
    setDoc((d) => (d?.kind === "asset" ? { ...d, url: local } : d));
    setReplacing(true);
    setError(null);
    try {
      const [data, size] = await Promise.all([base64Of(file), file.type === "image/svg+xml" ? null : sizeOf(local)]);
      const next = await getApi().replaceAsset(entry.id, { version: kept?.version ?? entry.version, type: file.type, data, ...(size ?? {}) });
      keepEntry(next);
      setEntry(next);
      const mine = next.doc.kind === "asset" ? { ...next.doc, alt: keepAlt } : next.doc;
      setDoc(mine);
      setUnsaved(id, sameDoc(next.doc, mine) ? null : { version: next.version, doc: mine });
      flash(`Replaced in ${where}`);
      announce(`Picture replaced. Every page that shows it shows the new one.`);
    } catch (err) {
      for (const undo of swapped) undo();
      setDoc((d) => (d?.kind === "asset" ? { ...d, url: was } : d));
      URL.revokeObjectURL(local);
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      setError(err instanceof Error ? err.message : "Couldn’t replace the picture.");
    } finally {
      setReplacing(false);
    }
  };

  // A new share picture: shown in the picker at once, added to the
  // corpus as an asset in its own commit, and picked once it has an id.
  const [uploading, setUploading] = useState<string | null>(null);
  const upload = async (file: File) => {
    if (!entry || latest.current?.kind !== "page" || uploading) return;
    const local = URL.createObjectURL(file);
    setUploading(local);
    setError(null);
    try {
      const d = latest.current;
      const [data, size] = await Promise.all([base64Of(file), file.type === "image/svg+xml" ? null : sizeOf(local)]);
      const slug = (d.path ?? "").replace(/^\/+|\/+$/g, "").replace(/\//g, "-") || "home";
      const alt = d.seoTitle || d.title;
      const { id: asset } = await getApi().addAsset({ type: file.type, data, ...(size ?? {}), alt, hint: `${slug}-share` });
      uploaded.push({ kind: "asset", id: asset, title: alt || asset, detail: local } as IndexItem);
      const now = latest.current;
      if (now?.kind === "page") change({ ...now, image: asset });
      announce("Picture uploaded and picked as the share image.");
    } catch (err) {
      URL.revokeObjectURL(local);
      setError(err instanceof Error ? err.message : "Couldn’t upload the picture.");
    } finally {
      setUploading(null);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void save();
    }
  };

  const early = entry ? undefined : opening.get(id);
  const title = entry?.title ?? early?.title ?? "";
  // The index names an asset with no file by its id instead of a URL.
  const earlyUrl = early?.detail && early.detail !== early.id ? early.detail : undefined;
  const edges = useScrollEdges([doc !== null]);
  return (
    <div className="ed" onKeyDown={onKey}>
      <div className={`ed__bar${edges.top ? " is-scrolled" : ""}`}>
        <Tip text="Back to Content" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={back}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <div className="ed__heading">
          <span className="ed__title">{title || "…"}</span>
          {entry && (
            <span className="ed__meta" title={entry.file}>
              {dirty ? (
                <>
                  <span className="nav__dot" aria-hidden="true" />
                  Unsaved changes
                </>
              ) : (
                `${kindLabel(entry)}${entry.path ? ` · ${entry.path}` : ""}`
              )}
            </span>
          )}
        </div>
        {entry?.path && !samePage(entry.path, pagePath()) && (
          <button type="button" className="btn btn--mini" onClick={() => openPage(entry.path!)}>
            Open page
          </button>
        )}
        <button type="button" className="btn btn--mini btn--primary" disabled={!dirty || saving || !!uploading || !!entry?.readOnly} onClick={() => void save()}>
          {saving ? "Saving…" : uploading ? "Uploading…" : dirty ? "Save" : "Saved"}
        </button>
      </div>
      {error && (
        <div className="ed__error" role="alert">
          <p>{error}</p>
          {conflict && (
            <button type="button" className="btn btn--sm" onClick={() => void load(true)}>
              Load new version
            </button>
          )}
        </div>
      )}
      {entry?.readOnly && <p className="ed__note">{entry.readOnly}</p>}
      {others.length > 0 && !entry?.readOnly && (
        <p className="ed__note ed__note--peers" role="status">
          {others.map((p) => (
            <Face key={p.handle} handle={p.handle} name={p.name} small />
          ))}
          <span>
            {others.length === 1 ? `${others[0]!.name} is` : `${others.map((p) => p.name.split(" ")[0]).join(" and ")} are`} editing this too. Saves merge with theirs unless you both change the same paragraph.
          </span>
        </p>
      )}
      <div className={`ed__scroll${!doc && !error && !earlyUrl ? " is-loading" : ""}`} ref={edges.ref} onScroll={edges.onScroll}>
        {!doc && !error && (earlyUrl ? (
            <div className="ed__doc ed__doc--wide">
              <AssetStage url={earlyUrl} alt="" busy={false} />
            </div>
          ) : (
            <Loading label="Opening…" />
          ))}
        {doc && <DocFields page={entry?.path} agent={entry?.readOnly ? undefined : agent} self={id} doc={doc} saved={entry?.doc ?? null} onChange={change} disabled={!!entry?.readOnly} firstRef={first} onReplace={entry?.readOnly ? undefined : (f) => void replace(f)} replacing={replacing} hasAgent={!!agent} onUpload={entry?.readOnly ? undefined : (f) => void upload(f)} uploading={uploading} />}
        {entry && !entry.readOnly && (
          <div className={`ed__foot${doc && doc.kind !== "page" && doc.kind !== "markdown" ? " ed__foot--wide" : ""}`}>
            {release ? (
              <p>Saving adds this change to {where} as you; it publishes with the release. ⌘S saves.</p>
            ) : (
              <>
                <p>No release is active, so saving changes the live site’s content. Start a release to review changes before they publish.</p>
                <button type="button" className="btn btn--mini" onClick={() => store.set({ modal: { kind: "newRelease" } })}>
                  Start a release
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Ask the agent for a control on this page: a line of words, sent to the release's chat. */
function AskSetting({ page: at, agent }: { page: string; agent: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const send = () => {
    const words = text.trim();
    if (!words) return;
    void postMessage(`@${agent.id} Add a page setting to ${at}: ${words}`).catch(() => flash("Couldn’t send that. Ask in chat instead.", "info"));
    flash(`Asked ${agent.name}. The setting shows here once it’s built.`);
    setText("");
    setOpen(false);
  };
  return (
    <div className="ed__field ed__ask">
      {open ? (
        <>
          <AutoText className="ed__input" value={text} onChange={setText} label="The setting you want" placeholder="A switch that hides the news section" />
          <span className="ed__actions">
            <button type="button" className="btn btn--mini" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn--mini btn--primary" disabled={!text.trim()} onClick={send}>
              Ask {agent.name}
            </button>
          </span>
        </>
      ) : (
        <div>
          <button type="button" className="btn btn--mini" onClick={() => setOpen(true)}>
            Ask for a setting
          </button>
        </div>
      )}
      <span className="ed__help">Describe a control you want here, like a switch that hides a section. {agent.name} builds it and it appears in this list.</span>
    </div>
  );
}

const PAGE_FIELD = "@page/";

function DocFields({ page: at, agent, self, doc, saved, onChange, disabled, firstRef, onReplace, replacing, hasAgent, onUpload, uploading }: { page?: string; agent?: { id: string; name: string }; self: string; doc: EntryDoc; saved: EntryDoc | null; onChange: (d: EntryDoc) => void; disabled: boolean; firstRef: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>; onReplace?: (file: File) => void; replacing: boolean; hasAgent: boolean; onUpload?: (file: File) => void; uploading: string | null }) {
  const assetUrl = useAssetUrl();
  // A page's settings: alone (a page built by hand), or first among its content's fields.
  const settings = !!at && (doc.kind === "json" || doc.kind === "markdown") && (self.startsWith("page:") || doc.fields.some((f) => f.path.startsWith(PAGE_FIELD)));
  const pageProps = settings
    ? {
        onImage: async (file: File) => (await getApi().pageImage({ page: at!, type: file.type, data: await base64Of(file) })).url,
        ...(agent ? { extra: <AskSetting page={at!} agent={agent} />, extraBefore: (doc as { fields: { path: string }[] }).fields.find((f) => !self.startsWith("page:") && !f.path.startsWith(PAGE_FIELD))?.path } : {}),
      }
    : {};
  switch (doc.kind) {
    case "page":
      return (
        <div className="ed__doc">
          {doc.path !== undefined && <PageSettings doc={doc} saved={saved?.kind === "page" ? saved : null} onChange={onChange} disabled={disabled} hasAgent={hasAgent} onUpload={onUpload} uploading={uploading} />}
          {doc.unsupported.length > 0 && <p className="ed__note">Some sections of this page can’t be shown as text ({doc.unsupported.length}); they stay as they are when you save.</p>}
          <AutoText className="ed__h1" value={doc.title} onChange={(title) => onChange({ ...doc, title })} placeholder="Title" label="Title" disabled={disabled} inputRef={firstRef} single />
          {doc.path === undefined && <AutoText className="ed__lede" value={doc.description} onChange={(description) => onChange({ ...doc, description })} placeholder="A sentence about this page, for search results and previews" label="Description" disabled={disabled} />}
          <BlockEditor className="ed__blocks" value={doc.body} onChange={(body) => onChange({ ...doc, body })} placeholder="Write the page, or type / for blocks" label="Page text" disabled={disabled} notice={flash} assetUrl={assetUrl} />
        </div>
      );
    case "markdown":
      return (
        <div className="ed__doc">
          <Fields self={self} fields={doc.fields} onChange={(fields) => onChange({ ...doc, fields })} disabled={disabled} {...pageProps} />
          <BlockEditor className="ed__blocks" value={doc.body} onChange={(body) => onChange({ ...doc, body })} placeholder="Write, or type / for blocks" label="Body" disabled={disabled} notice={flash} assetUrl={assetUrl} />
        </div>
      );
    case "json":
      return (
        <div className="ed__doc ed__doc--wide">
          <Fields self={self} fields={doc.fields} onChange={(fields) => onChange({ ...doc, fields })} disabled={disabled} {...pageProps} />
        </div>
      );
    case "claim":
      return (
        <div className="ed__doc ed__doc--wide">
          <label className="ed__field">
            <span className="ed__label">Statement</span>
            <AutoText className="ed__input" value={doc.statement} onChange={(statement) => onChange({ ...doc, statement })} label="Statement" disabled={disabled} />
          </label>
          <label className="ed__field">
            <span className="ed__label">Value</span>
            <input className="input" value={doc.value} onChange={(e) => onChange({ ...doc, value: e.target.value })} disabled={disabled} placeholder="The figure it carries, like $49" />
          </label>
          <p className="ed__help">Every page that cites this claim shows the new value after a save.</p>
        </div>
      );
    case "asset":
      return <AssetFields doc={doc} onChange={onChange} disabled={disabled} onReplace={onReplace} replacing={replacing} />;
  }
}

/** The picture centred in its well. */
function AssetStage({ url, alt, busy }: { url: string | null; alt: string; busy: boolean }) {
  return <div className={`ed__stage${busy ? " is-busy" : ""}`}>{url ? <img src={url} alt={alt} decoding="async" /> : <span className="ed__help">No picture yet</span>}</div>;
}

/** An asset on a stage: the picture centred in a well at the top, what it is beneath, and Replace. */
function AssetFields({ doc, onChange, disabled, onReplace, replacing }: { doc: Extract<EntryDoc, { kind: "asset" }>; onChange: (d: EntryDoc) => void; disabled: boolean; onReplace?: (file: File) => void; replacing: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  // Each fact stays on one line (no-break spaces); a narrow panel wraps between them.
  const facts = [doc.file?.split("/").pop(), doc.width && doc.height ? `${doc.width}\u00a0×\u00a0${doc.height}` : null, doc.uses ? `Used\u00a0in\u00a0${doc.uses}\u00a0place${doc.uses === 1 ? "" : "s"}` : null].filter(Boolean);
  return (
    <div className="ed__doc ed__doc--wide">
      <AssetStage url={doc.url} alt={doc.alt} busy={replacing} />
      <div className="ed__asset">
        <span className="ed__facts">{facts.join(" · ")}</span>
        {onReplace && (
          <>
            <button type="button" className="btn btn--mini" disabled={disabled || replacing} onClick={() => input.current?.click()}>
              {replacing ? "Replacing…" : "Replace…"}
            </button>
            <input
              ref={input}
              type="file"
              accept={IMAGE_TYPES}
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onReplace(f);
              }}
            />
          </>
        )}
      </div>
      <label className="ed__field">
        <span className="ed__label">Alt text</span>
        <AutoText className="ed__input" value={doc.alt} onChange={(alt) => onChange({ ...doc, alt })} label="Alt text" disabled={disabled} />
      </label>
      <p className="ed__help">What the image shows, for people who can’t see it. Replacing the picture changes it everywhere it’s used; its alt text stays.</p>
    </div>
  );
}

/** A page's settings: where it lives, and how search and link previews show it. */
const IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml";

function PageSettings({ doc, saved, onChange, disabled, hasAgent, onUpload, uploading }: { doc: Extract<EntryDoc, { kind: "page" }>; saved: Extract<EntryDoc, { kind: "page" }> | null; onChange: (d: EntryDoc) => void; disabled: boolean; hasAgent: boolean; onUpload?: (file: File) => void; uploading: string | null }) {
  const assets = useAssets(uploading ? 1 : 0);
  const file = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const pickRef = useRef<HTMLButtonElement>(null);
  const image = assets.find((a) => a.id === doc.image);
  const moved = !!saved?.path && doc.path !== saved.path;
  const items: MenuItem[] = [
    { label: "Site’s Default", checked: !doc.image, onSelect: () => onChange({ ...doc, image: "" }) },
    ...(onUpload ? [{ label: "Upload…", icon: <Plus size={14} />, onSelect: () => file.current?.click() }] : []),
    ...(assets.length ? [{ kind: "separator" } as MenuItem] : []),
    ...assets.map((a): MenuItem => ({ label: a.title, checked: a.id === doc.image, icon: a.detail ? <img className="ed__thumb" src={a.detail} alt="" /> : <ImageIcon />, onSelect: () => onChange({ ...doc, image: a.id }) })),
  ];
  return (
    <section className="ed__settings" aria-label="Page settings">
      <label className="ed__row">
        <span className="ed__label">Path</span>
        <input className="input ed__path" value={doc.path ?? ""} onChange={(e) => onChange({ ...doc, path: e.target.value.replace(/\s+/g, "-") })} disabled={disabled} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="/page" />
      </label>
      {moved && <p className="ed__help ed__row-help">{hasAgent ? `Saving moves the page here and asks ${firstAgentName()} to serve it at the new path, with the old one redirecting.` : "Saving moves the page here. The site may need its route changed to serve it."}</p>}
      <label className="ed__row">
        <span className="ed__label">Search title</span>
        <input className="input" value={doc.seoTitle ?? ""} onChange={(e) => onChange({ ...doc, seoTitle: e.target.value })} disabled={disabled} placeholder={doc.title || "The page’s title"} />
      </label>
      <label className="ed__row">
        <span className="ed__label">Description</span>
        <AutoText className="ed__input" value={doc.description} onChange={(description) => onChange({ ...doc, description })} placeholder="A sentence for search results and link previews" label="Description" disabled={disabled} />
      </label>
      <div className="ed__row">
        <span className="ed__label" id="ed-share">Share image</span>
        <button ref={pickRef} type="button" className="btn btn--sm ed__pick" aria-labelledby="ed-share" aria-haspopup="menu" aria-expanded={picking} disabled={disabled || !!uploading || (assets.length === 0 && !onUpload)} onClick={() => setPicking((o) => !o)}>
          {uploading ? <img className="ed__thumb" src={uploading} alt="" /> : image?.detail ? <img className="ed__thumb" src={image.detail} alt="" /> : <ImageIcon size={14} />}
          <span>{uploading ? "Uploading…" : image ? image.title : "Site’s Default"}</span>
          <ChevronDown size={12} />
        </button>
        <Menu items={items} open={picking} onClose={() => setPicking(false)} anchor={pickRef} prefer="bottom" align="start" label="Share image" />
        <input
          ref={file}
          type="file"
          accept={IMAGE_TYPES}
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f && onUpload) onUpload(f);
          }}
        />
      </div>
    </section>
  );
}

/** Every picture on the page showing `from`, shown from `to` now; each returns an undo. */
function swapImages(from: string, to: string): (() => void)[] {
  const { doc } = page();
  const abs = (u: string) => new URL(u, doc.baseURI).href;
  const target = abs(from);
  const undo: (() => void)[] = [];
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    if (img.currentSrc !== target && abs(img.getAttribute("src") ?? "") !== target) continue;
    const src = img.getAttribute("src");
    const srcset = img.getAttribute("srcset");
    img.removeAttribute("srcset");
    img.src = to;
    undo.push(() => {
      if (src !== null) img.setAttribute("src", src);
      if (srcset !== null) img.setAttribute("srcset", srcset);
    });
  }
  return undo;
}

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error("Couldn’t read that file."));
    r.readAsDataURL(file);
  });
}

function sizeOf(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
