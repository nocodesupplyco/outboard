// Who else is here: stacked avatars on the dock's top beside the release's
// state, opening to a list of where each person is — in another
// release, it says which — and what they're doing. People come from
// presence beats (never committed); an agent is here while it is working on
// a thread. Nothing renders when you are alone.

import { useRef, useState } from "react";
import { agentName, isAgent, navigateTo } from "./actions.js";
import { Face as PersonFace } from "./face.js";
import { useEscape, useOutside } from "./layers.js";
import { pagePath } from "./page.js";
import { GENERAL_NAME } from "./format.js";
import { useApp } from "./store.js";
import { Portal, Tip, usePlacement } from "./ui/primitives.js";

interface Here {
  id: string;
  name: string;
  agent: boolean;
  line: string;
  page: string | null;
}

const SHOWN = 3;

export function PresenceStack() {
  const me = useApp((s) => s.session?.user.handle ?? null);
  const present = useApp((s) => s.present);
  const threads = useApp((s) => s.threads);
  const scope = useApp((s) => s.scope);
  const releases = useApp((s) => s.session?.releases);
  const where = (sc: string) => (sc === scope ? "" : ` in ${sc === "main" ? GENERAL_NAME : (releases?.find((r) => r.slug === sc)?.name ?? sc)}`);
  const btn = useRef<HTMLButtonElement | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const pos = usePlacement(open, btn, pop, "bottom", "end", 6);
  useEscape(open, () => {
    setOpen(false);
    btn.current?.focus();
  });
  useOutside([btn, pop], open, () => setOpen(false));

  const here: Here[] = [
    ...present
      .filter((p) => p.handle !== me)
      .map((p) => ({
        id: p.handle,
        name: p.name,
        agent: false,
        line: `${p.state === "commenting" ? "Commenting on" : p.state === "editing" ? "Editing" : "Viewing"} ${pageLabel(p.title, p.page)}${where(p.scope)}`,
        page: p.page,
      })),
    ...threads
      .filter((t) => t.agent?.state === "working" && !t.resolved)
      .map((t) => ({ id: `${t.agent!.id}:${t.id}`, name: agentName(t.agent!.id), agent: true, line: `Working on #${t.number}`, page: t.page.path })),
  ];
  if (here.length === 0) return null;

  const names = here.map((h) => h.name);
  const label = here.length === 1 ? `${names[0]} is here` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} are here`;
  const extra = here.length - SHOWN;

  return (
    <>
      <Tip text={label} prefer="bottom">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el as HTMLButtonElement;
              tip.ref(el);
            }}
            type="button"
            className="here"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {here.slice(0, extra > 0 ? SHOWN - 1 : SHOWN).map((h) => (
              <Face key={h.id} who={h} />
            ))}
            {extra > 0 && <span className="here__more">+{extra + 1}</span>}
          </button>
        )}
      </Tip>
      {open && (
        <Portal>
          <div ref={pop} className="popover here__list" role="dialog" aria-label="Here now" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? "visible" : "hidden" }}>
            <p className="here__title">Here now</p>
            <ul>
              {here.map((h) => {
                const elsewhere = h.page !== null && h.page !== pagePath();
                return (
                  <li key={h.id} className="here__row">
                    <Face who={h} />
                    <span className="here__who">
                      <span className="here__name">{h.name}</span>
                      <span className="here__line">{h.line}</span>
                    </span>
                    {elsewhere && (
                      <button type="button" className="btn btn--mini" onClick={() => navigateTo(h.page!)}>
                        Go
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </Portal>
      )}
    </>
  );
}

function Face({ who }: { who: Here }) {
  return <PersonFace handle={who.id.split(":")[0]!} name={who.name} agent={who.agent || isAgent(who.id)} small className="here__face" />;
}

function pageLabel(title: string | undefined, path: string): string {
  // "Pricing · Meridian" → "Pricing"; fall back to the path.
  const t = title?.split(/\s[·|–—-]\s/)[0]?.trim();
  return t || path;
}
