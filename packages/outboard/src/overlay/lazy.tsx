// The overlay's lazy views. The dock, the pins, the chat and Edit
// mode are in overlay.js; Settings, the entry editor, the canvas, the
// device preview and Move mode are chunks of their own, imported when their
// view first opens. So the first one opened is never a wait either, each
// chunk is fetched once the page has settled — unless the browser asks to
// save data — and the browser keeps it for good (its name is its hash).

import { Component, lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { Loading } from "./ui/primitives.js";

const chunks = {
  settings: () => import("./settings.js"),
  entry: () => import("./entry.js"),
  canvas: () => import("./canvas.js"),
  preview: () => import("./preview.js"),
  move: () => import("./move.js"),
};

/** Reload onto the Outboard the site serves now. A browser keeps the
 *  loader for five minutes, so a plain reload within that of a deploy
 *  brought back the same overlay, asking for chunks the new deploy doesn't
 *  have: the loader is fetched afresh first, and the page reloaded onto it. */
export function reloadFresh(): void {
  const base = (document.querySelector("script[data-outboard-base]") as HTMLScriptElement | null)?.dataset.outboardBase ?? "/outboard";
  const again = () => location.reload();
  fetch(`${base}/loader.js`, { cache: "reload" }).then(again, again);
}

/** A chunk that didn't arrive — offline, or a newer Outboard deployed since
 *  this page loaded, which names its chunks anew — says so, in place of the
 *  view, rather than taking the overlay down with it. */
class Missing extends Component<{ quiet: boolean; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <div className="empty">
        <p>This part of Outboard didn’t load. Reload the page to open it.</p>
        <button type="button" className="btn btn--sm btn--primary" onClick={reloadFresh}>
          Reload
        </button>
      </div>
    );
  }
}

/** A component from a chunk, shown in a Suspense of its own: `fallback` while the chunk loads. */
function later<P extends object>(get: () => Promise<ComponentType<P>>, fallback: ReactNode = null): ComponentType<P> {
  const Inner = lazy(() => get().then((c) => ({ default: c })));
  function Later(props: P) {
    return (
      <Missing quiet={fallback === null}>
        <Suspense fallback={fallback}>
          <Inner {...props} />
        </Suspense>
      </Missing>
    );
  }
  return Later;
}

export const SettingsView = later(() => chunks.settings().then((m) => m.SettingsView), <Loading label="Loading…" />);
export const EntryEditor = later(() => chunks.entry().then((m) => m.EntryEditor), <Loading label="Opening…" />);
export const Canvas = later(() => chunks.canvas().then((m) => m.Canvas));
export const DeviceStage = later(() => chunks.preview().then((m) => m.DeviceStage));
export const MoveLayer = later(() => chunks.move().then((m) => m.MoveLayer));

let fetched = false;

/** Fetch every chunk once the page is idle, so a view opens at once the first time too. */
export function prefetchViews(): void {
  if (fetched) return;
  fetched = true;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return;
  const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 200));
  setTimeout(
    () =>
      idle(() => {
        for (const get of Object.values(chunks)) void get().catch(() => undefined);
      }),
    1500,
  );
}
