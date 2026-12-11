// Suggested rewrites in Edit mode (reshaped).
// Suggest is a way to ask, built from what Outboard already has: it opens the
// comment box on the words being edited, the person says what they want
// ("shorter", "less salesy"), and the answer is a block of options under the
// box, written by the writer's quick model. Nothing is posted or saved by
// the ask. While the box is open it is the one thing floating: the edit's
// bar steps aside, and the box's bottom edge carries the arrows that step
// through the options on the page (how a phone, where nothing hovers, reads
// each one in place) with the edit's own Cancel and Save. To get others, the
// person changes what they asked and sends it again.
//
// `Options` is the block on its own: a group of choices, one current. An
// agent's question that offers answers ends in the same block (thread.tsx).

import { announce, discardDraft, getApi } from "./actions.js";
import { parseInline } from "./editor/markdown.js";
import { Check, ChevronLeft, ChevronRight } from "./ui/icons.js";
import { store, useApp, type Suggestions } from "./store.js";

export type RewriteKind = Suggestions["kind"];

/** What Edit mode opens Suggest with: the words, how they are written, and where they sit. */
export type SuggestSubject = Pick<Suggestions, "text" | "kind" | "within" | "page" | "context">;

/** Begin (or come back to) suggestions for these words: options already written for the same words are kept. */
export function openSuggestions(subject: SuggestSubject): void {
  const was = store.get().suggest;
  if (was && was.text === subject.text && was.kind === subject.kind && was.within === subject.within) return;
  store.set({ suggest: { ...subject, phase: "idle", options: [], active: -1, hover: null } });
}

let ticket = 0;

/** Ask for options: what the person typed. Asked again, with the ask changed or not, a new set takes the place of the last, and says something else. */
export function askSuggestions(ask: string): void {
  const s = store.get().suggest;
  if (!s || s.phase === "loading") return;
  const t = ++ticket;
  // The words go back to how they were while new options are written.
  store.set({ suggest: { ...s, phase: "loading", options: [], active: -1, hover: null } });
  const { error: _gone, ...rest } = s;
  getApi()
    .rewrites({ text: s.text, kind: s.kind, ...(ask.trim() ? { ask: ask.trim() } : {}), ...(s.within ? { within: s.within } : {}), ...(s.page ? { page: s.page } : {}), ...(s.context ? { context: s.context } : {}), ...(s.options.length ? { shown: s.options } : {}) })
    .then((r) => {
      if (t !== ticket || !store.get().suggest) return;
      store.set({ suggest: { ...rest, phase: "ready", options: r.options, active: -1, hover: null } });
      announce(`${r.options.length} suggestions. Choose one to see it in place.`);
    })
    .catch((e: unknown) => {
      if (t !== ticket || !store.get().suggest) return;
      store.set({ suggest: { ...rest, phase: "failed", options: [], active: -1, hover: null, error: e instanceof Error ? e.message : "Couldn’t get suggestions just now." } });
    });
}

/** Make an option the one the page shows (-1: the words as they were). */
export function showOption(i: number): void {
  const s = store.get().suggest;
  if (s) store.set({ suggest: { ...s, active: i, hover: null } });
}

/** Show an option only while it is pointed at (null: back to the current one). */
export function hoverOption(i: number | null): void {
  const s = store.get().suggest;
  if (s && s.hover !== i) store.set({ suggest: { ...s, hover: i } });
}

/** One step along the options from the box's foot: … → original → 1 → 2 → 3 → original → … */
export function stepOption(by: 1 | -1): void {
  const s = store.get().suggest;
  if (!s || !s.options.length) return;
  const n = s.options.length + 1;
  const next = ((s.active + 1 + by + n) % n) - 1;
  showOption(next);
  announce(next < 0 ? "The words as they were." : `Option ${next + 1} of ${s.options.length}: ${s.options[next]}`);
}

/** Suggestions end with the edit they belong to. */
export function endSuggestions(): void {
  ticket++;
  if (store.get().suggest) store.set({ suggest: null });
}

/** A choice as it will read: inline Markdown drawn as its marks, a line break as one. */
function Shown({ text, kind }: { text: string; kind: RewriteKind }) {
  if (kind !== "inline")
    return (
      <>
        {text.split("\n").map((line, i) => (
          <span key={i}>
            {i > 0 && <br />}
            {line}
          </span>
        ))}
      </>
    );
  return (
    <>
      {parseInline(text).map((r, i) => {
        let node: React.ReactNode = r.text;
        if (r.marks?.includes("em")) node = <em>{node}</em>;
        if (r.marks?.includes("strong")) node = <strong>{node}</strong>;
        if (r.href) node = <span className="opts__link">{node}</span>;
        return <span key={i}>{node}</span>;
      })}
    </>
  );
}

/** A block of choices, one of them current and marked with a check: each a button, so Tab and Return work it as they do any other. `spent` is a choice already made (an answered question): it shows, and can't be made again. */
export function Options({ options, active, kind = "plain", label, spent = false, onPoint, onPick }: { options: string[]; active: number; kind?: RewriteKind; label: string; spent?: boolean; onPoint?: (i: number | null) => void; onPick: (i: number) => void }) {
  return (
    <div className={`opts${spent ? " is-spent" : ""}`} role="group" aria-label={label} onMouseLeave={() => onPoint?.(null)}>
      {options.map((o, i) => (
        <button key={`${i}:${o}`} type="button" className={`opts__item${i === active ? " is-on" : ""}`} aria-pressed={i === active} disabled={spent} onMouseEnter={() => onPoint?.(i)} onFocus={() => onPoint?.(i)} onBlur={() => onPoint?.(null)} onClick={() => onPick(i)}>
          <span className="opts__words">
            <Shown text={o} kind={kind} />
          </span>
          {i === active && <Check size={14} />}
        </button>
      ))}
    </div>
  );
}

/** The edit the suggestions belong to: its own Save, for the box's foot. */
let edit: { save(): void } | null = null;
export function bindSuggestEdit(to: typeof edit): void {
  edit = to;
}

/** Under the box: the options (while they're written, three lines breathing; or why none came), then along the bottom edge the way through them one at a time and the edit's own Cancel and Save, so the box is the one thing floating while it is open. */
export function SuggestAnswer() {
  const s = useApp((st) => st.suggest);
  if (!s || s.phase === "idle") return null;
  const n = s.options.length;
  return (
    <div className="sugg" aria-busy={s.phase === "loading"}>
      {n > 0 && (
        <Options
          options={s.options}
          active={s.active}
          kind={s.kind}
          label="Suggestions"
          onPoint={hoverOption}
          onPick={(i) => {
            showOption(i);
            announce(`Option ${i + 1} of ${n} in place. Save keeps it.`);
          }}
        />
      )}
      {s.phase === "loading" && (
        <div className="opts" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="opts__wait">
              <span style={{ width: `${[92, 78, 86][i]}%` }} />
              <span style={{ width: `${[54, 66, 40][i]}%` }} />
            </div>
          ))}
        </div>
      )}
      {s.phase === "failed" && (
        <p className="composer__error" role="alert">
          {s.error}
        </p>
      )}
      {s.phase === "ready" && n > 0 && (
        <div className="sugg__foot">
          <div className="sugg__step" role="group" aria-label="Step through the suggestions">
            <button type="button" className="icon-btn" aria-label="Previous suggestion" title="Previous suggestion" onClick={() => stepOption(-1)}>
              <ChevronLeft />
            </button>
            <span className="sugg__count">{s.active < 0 ? "Original" : `${s.active + 1} of ${n}`}</span>
            <button type="button" className="icon-btn" aria-label="Next suggestion" title="Next suggestion" onClick={() => stepOption(1)}>
              <ChevronRight />
            </button>
          </div>
          {/* Not these: the words go back as they were and the box closes, the field still being edited, its bar (Suggest, Comment) under it again. */}
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => {
              showOption(-1);
              discardDraft();
            }}
          >
            Cancel
          </button>
          <button type="button" className="btn btn--sm btn--primary" disabled={s.active < 0} onClick={() => edit?.save()}>
            Save
          </button>
        </div>
      )}
    </div>
  );
}
