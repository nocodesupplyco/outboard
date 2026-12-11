// Past releases: every release that went live, newest first, from
// the last row of the release menu. Each can be undone — a new release
// that takes its changes back off the site, keeping what published since —
// or the site rolled back to before it. Either is a draft first: reviewed
// and published like any release, so nothing changes live from here.

import { useRef, useState } from "react";
import type { Release } from "../server/types.js";
import { flash, undoRelease } from "./actions.js";
import { useEscape, useScrollEdges } from "./layers.js";
import { publishTime, releaseHue } from "./format.js";
import { store, useApp } from "./store.js";
import { ChevronLeft, More } from "./ui/icons.js";
import { Menu, Tip, type MenuItem } from "./ui/primitives.js";

export function openPastReleases(): void {
  store.set({ view: { kind: "past" }, sidebarOpen: true, palette: null });
}

/** What has become of a published release: undone by a published undo, or one in draft. */
function undoneBy(slug: string, releases: readonly Release[]): { name: string; live: boolean } | null {
  const undos = releases.filter((r) => r.undoes?.slugs.includes(slug));
  const live = undos.find((r) => r.published);
  if (live) return { name: live.name, live: true };
  const draft = undos[0];
  return draft ? { name: draft.name, live: false } : null;
}

function PastMenu({ release, later, canEdit }: { release: Release; later: Release[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  if (!canEdit) return null;
  const start = (before: boolean) => async () => {
    try {
      await undoRelease(release.slug, before);
    } catch (e) {
      flash(e instanceof Error ? e.message : "Couldn’t start the undo.", "problem");
    }
  };
  const names = later.map((r) => `“${r.name}”`);
  const since = later.length === 0 ? " Any change made since goes too." : ` ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}, published since, ${later.length === 1 ? "is" : "are"} undone too, with any other change since.`;
  const items: MenuItem[] = [
    {
      label: "Undo this release…",
      onSelect: () =>
        store.set({
          modal: {
            kind: "confirm",
            title: `Undo “${release.name}”?`,
            message: "Outboard starts a release that takes its changes back off the site. Changes published since stay. Nothing goes live until you review and publish it.",
            confirm: "Start undo",
            busyLabel: "Starting…",
            destructive: false,
            run: start(false),
          },
        }),
    },
    {
      label: "Roll back to before it…",
      onSelect: () =>
        store.set({
          modal: {
            kind: "confirm",
            title: `Roll back to before “${release.name}”?`,
            message: `Outboard starts a release that puts the site back as it was before “${release.name}” published.${since} Comments stay. Nothing goes live until you review and publish it.`,
            confirm: "Start roll back",
            busyLabel: "Starting…",
            destructive: false,
            run: start(true),
          },
        }),
    },
  ];
  return (
    <>
      <Tip text="More" prefer="bottom">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className="icon-btn chg__menu"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-label={`More for ${release.name}`}
            onClick={() => setOpen((o) => !o)}
          >
            <More />
          </button>
        )}
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} label={release.name} items={items} />
    </>
  );
}

export function PastReleasesView() {
  const session = useApp((s) => s.session);
  const back = () => store.set({ view: { kind: "list" } });
  useEscape(true, back);
  const edges = useScrollEdges([session?.releases]);
  const releases = session?.releases ?? [];
  const past = releases.filter((r) => r.published).sort((a, b) => b.published!.at.localeCompare(a.published!.at));
  const canEdit = !!session?.user.can?.edit;
  const nameOf = (handle: string) => session?.users.find((u) => u.handle === handle)?.name ?? handle;
  return (
    <div className="ed rel">
      <div className={`ed__bar${edges.top ? " is-scrolled" : ""}`}>
        <Tip text="Back to Chat" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={back}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <div className="ed__heading">
          <span className="ed__title">Past releases</span>
        </div>
      </div>
      <div className="ed__scroll" ref={edges.ref} onScroll={edges.onScroll}>
        <div className="rel__body">
          {past.length === 0 ? (
            <p className="empty">No release has been published yet. Each one lists here once it goes live, with a way to undo it.</p>
          ) : (
            <ul className="chg">
              {past.map((r, i) => {
                const undone = undoneBy(r.slug, releases);
                return (
                  <li key={r.slug} className="chg__entry">
                    <div className="chg__head">
                      <span className="chg__icon" aria-hidden="true">
                        <span className="dot" style={{ background: `var(--rel-${releaseHue(r.slug, releases)})` }} />
                      </span>
                      <div className="chg__name">
                        <span className="chg__line">
                          <span className="chg__title">{r.name}</span>
                          {undone && <span className="tag mono nav__tag" title={undone.name}>{undone.live ? "Undone" : "Undo in draft"}</span>}
                        </span>
                        <span className="chg__meta">
                          {publishTime(r.published!.at)} · {nameOf(r.published!.by)}
                        </span>
                      </div>
                      <PastMenu release={r} later={past.slice(0, i)} canEdit={canEdit} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
