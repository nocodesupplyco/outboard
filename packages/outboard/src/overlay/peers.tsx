// Who is typing where: a teammate editing a field on this page, in
// this release, gets an outline in their colour with their name on it, so
// two people see each other before they type over each other. It comes from
// presence beats (server/presence.ts), never from the page's content: no
// keystrokes travel, only which field someone is in, and only while they are.
// Edit mode holds back on an outlined field until it's clicked a second time.

import { u } from "./scale.js";
import { useEffect, useRef } from "react";
import type { Present } from "../server/presence.js";
import { peer } from "./format.js";
import { onPageChange, onTop, page, samePage } from "./page.js";
import { store, useApp } from "./store.js";

/** Someone else typing in this element now, on this page and release. */
export function typistIn(el: Element, people: readonly Present[] = store.get().present): Present | null {
  const s = store.get();
  const me = s.session?.user.handle ?? null;
  const field = el.getAttribute("data-outboard-field");
  const src = el.getAttribute("data-outboard-src");
  return (
    people.find((p) => p.handle !== me && p.scope === s.scope && samePage(p.page, location.pathname) && ((!!field && p.where?.field === field) || (!!src && p.where?.src === src))) ?? null
  );
}

/** The elements a person's beat names on this page: every copy of a field, or the element served from a source position. */
function elementsOf(p: Present, doc: Document): HTMLElement[] {
  const attr = p.where?.field ? "data-outboard-field" : p.where?.src ? "data-outboard-src" : null;
  const value = p.where?.field ?? p.where?.src;
  if (!attr || !value) return [];
  return Array.from(doc.querySelectorAll<HTMLElement>(`[${attr}="${CSS.escape(value)}"]`)).filter((el) => el.getClientRects().length > 0);
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export function PeerOutlines() {
  const me = useApp((s) => s.session?.user.handle ?? null);
  const scope = useApp((s) => s.scope);
  const present = useApp((s) => s.present);
  const typing = present.filter((p) => p.handle !== me && p.scope === scope && (p.where?.field || p.where?.src) && samePage(p.page, location.pathname));
  const layer = useRef<HTMLDivElement>(null);
  const key = typing.map((p) => `${p.handle}\u0000${p.where?.field ?? ""}\u0000${p.where?.src ?? ""}`).join("\n");

  useEffect(() => {
    const root = layer.current;
    if (!root || typing.length === 0) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      const { doc } = page();
      const off = page().offset();
      root.replaceChildren();
      for (const p of typing) {
        const c = peer(p.handle, false);
        for (const el of elementsOf(p, doc)) {
          const r = onTop(el.getBoundingClientRect(), off);
          if (r.bottom < 0 || r.top > window.innerHeight) continue;
          const ring = document.createElement("div");
          ring.className = "peer-ring";
          ring.style.setProperty("--peer", c.bg);
          ring.style.transform = `translate(${r.left - u(3)}px, ${r.top - u(3)}px)`;
          ring.style.width = `${r.width + u(6)}px`;
          ring.style.height = `${r.height + u(6)}px`;
          const tag = document.createElement("span");
          tag.className = "peer-ring__tag";
          tag.style.background = c.bg;
          tag.style.color = c.ink;
          tag.textContent = firstName(p.name);
          ring.appendChild(tag);
          root.appendChild(ring);
        }
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    const { win } = page();
    win.addEventListener("scroll", schedule, { capture: true, passive: true });
    win.addEventListener("resize", schedule);
    window.addEventListener("outboard-layout", schedule);
    // A teammate's save swaps words in place: the field's box can change size.
    const watch = new MutationObserver(schedule);
    watch.observe(page().doc.body ?? page().doc.documentElement, { subtree: true, childList: true, characterData: true });
    const stopPage = onPageChange(schedule);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      stopPage();
      win.removeEventListener("scroll", schedule, { capture: true });
      win.removeEventListener("resize", schedule);
      window.removeEventListener("outboard-layout", schedule);
      root.replaceChildren();
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = typing.length === 0 ? "" : typing.length === 1 ? `${typing[0]!.name} is editing on this page.` : `${typing.length} people are editing on this page.`;
  return (
    <>
      <div ref={layer} className="peer-rings" aria-hidden="true" />
      <span className="sr-only" role="status">
        {label}
      </span>
    </>
  );
}
