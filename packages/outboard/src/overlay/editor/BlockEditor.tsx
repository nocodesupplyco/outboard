// The block editor's React shell: it mounts the controller on a
// plain element and draws the chrome around it — the selection toolbar, the
// + beside an empty line and the block menu it opens (also on `/`). The
// text itself is never rendered by React (editor.ts), so a keystroke never
// re-renders this component; the chrome re-renders at most once a frame,
// when the selection moves. The bar is the same on every screen, floating by
// the selection; on touch it sits just below it, where the system's own edit
// menu (above the selection) never covers it (HIG › Edit menus).

import { type ReactNode, forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Editor, type EditorState } from "./editor.js";
import type { AssetUrl } from "./dom.js";
import { parseMarkdown, type Source, serializeMarkdown } from "./markdown.js";
import { type Block, BUTTON_STYLES, type ButtonIntent, type Sel, type TurnInto } from "./model.js";
import { ArrowRight, StackIcon, BulletsIcon, ChevronDown, CodeIcon, H2Icon, H3Icon, H4Icon, Minus, NumbersIcon, ParagraphIcon, Plus, QuoteIcon } from "../ui/icons.js";
import { LinkField } from "./PagePicker.js";
import { LinkForm, MarkButtons, normalizeHref, useRoving } from "./FormatBar.js";
import { Menu, type MenuItem, Tip } from "../ui/primitives.js";
import { activeInside, useCoarse } from "../layers.js";
import { matchMentionables, type Mentionable } from "../mentions.js";
import { Face } from "../face.js";
import { u } from "../scale.js";
import { siteBlocks, useSiteExtensions } from "../site-extend.js";
import type { BlockField } from "../../mods/index.js";

export interface BlockEditorHandle {
  focus(): void;
  /** The Markdown now, with any change not yet sent. */
  flush(): string;
}

interface Props {
  value: string;
  onChange: (markdown: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  notice?: (message: string) => void;
  className?: string;
  /** Where an image's asset is served (`asset.about.office` → its URL). */
  assetUrl?: AssetUrl;
  /** A boxed field of saved words, such as an agent's instructions:
   *  no gutter, and only the blocks Markdown has (no buttons). */
  field?: boolean;
  /** Who `@` offers, drawn as chips, as in a comment. */
  people?: Mentionable[];
}

type Choice = { id: string; label: string; hint?: string; key?: string; icon: () => ReactNode; to: TurnInto | { type: "hr" } | { type: "button" } | { type: "embed"; component: string; props: Record<string, unknown> }; words: string };

const CHOICES: Choice[] = [
  { id: "p", label: "Text", key: "⌥⌘0", icon: () => <ParagraphIcon />, to: { type: "p" }, words: "text paragraph plain" },
  { id: "h2", label: "Heading", hint: "##", key: "⌥⌘2", icon: () => <H2Icon />, to: { type: "h", level: 2 }, words: "heading h2 section title" },
  { id: "h3", label: "Subheading", hint: "###", key: "⌥⌘3", icon: () => <H3Icon />, to: { type: "h", level: 3 }, words: "subheading h3 heading" },
  { id: "h4", label: "Small heading", hint: "####", key: "⌥⌘4", icon: () => <H4Icon />, to: { type: "h", level: 4 }, words: "small heading h4" },
  { id: "bullet", label: "Bulleted list", hint: "-", icon: () => <BulletsIcon />, to: { type: "li", list: "bullet" }, words: "bulleted list bullets ul unordered" },
  { id: "number", label: "Numbered list", hint: "1.", icon: () => <NumbersIcon />, to: { type: "li", list: "number" }, words: "numbered list numbers ol ordered" },
  { id: "quote", label: "Quote", hint: ">", icon: () => <QuoteIcon />, to: { type: "quote" }, words: "quote blockquote citation" },
  { id: "code", label: "Code", hint: "```", icon: () => <CodeIcon />, to: { type: "code" }, words: "code snippet pre" },
  { id: "hr", label: "Divider", hint: "---", icon: () => <Minus />, to: { type: "hr" }, words: "divider rule line separator hr" },
  { id: "button", label: "Button", hint: "→", icon: () => <ArrowRight />, to: { type: "button" }, words: "button cta call action link" },
];

/** The menu's choices for what was typed after `/`. */
export function matchChoices(query: string, field = false): Choice[] {
  const q = query.trim().toLowerCase();
  // The site's own blocks after Outboard's, in a page and never in a field.
  const site: Choice[] = field
    ? []
    : [...siteBlocks.values()].map((d) => ({
        id: `embed-${d.component}`,
        label: d.label,
        icon: () => d.icon ?? <StackIcon />,
        to: { type: "embed", component: d.component, props: { ...(d.defaults ?? {}) } },
        words: `${d.label} ${d.component.replace(/[-_.]/g, " ")} ${d.description ?? ""}`.toLowerCase(),
      }));
  const all = field ? CHOICES.filter((c) => c.id !== "button") : [...CHOICES, ...site];
  if (q === "") return all;
  return all.filter((c) => c.words.split(" ").some((w) => w.startsWith(q)) || c.label.toLowerCase().includes(q));
}

const TURN = CHOICES.filter((c) => c.id !== "hr" && c.id !== "button");

type MenuState = { query: string; top: number; left: number; via: "slash" | "plus"; active: number };

export const BlockEditor = forwardRef<BlockEditorHandle, Props>(function BlockEditor({ value, onChange, label, placeholder, disabled, notice, className, assetUrl, field, people }, ref) {
  const wrap = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const turnBtn = useRef<HTMLButtonElement>(null);
  const btnBar = useRef<HTMLDivElement>(null);
  const styleBtn = useRef<HTMLButtonElement>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const styleOpenRef = useRef(false);
  styleOpenRef.current = styleOpen;
  const editor = useRef<Editor | null>(null);
  const source = useRef<Source | null>(null);
  const last = useRef(value);
  const pending = useRef<Block[] | null>(null);
  /** What was sent lately, so its echo is known (newest last). */
  const echoes = useRef<string[]>([]);
  const frame = useRef(0);
  const change = useRef(onChange);
  change.current = onChange;
  const coarse = useCoarse();
  const menuId = useId();
  const [st, setSt] = useState<EditorState | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [linking, setLinking] = useState<{ sel: Sel; href: string } | null>(null);
  const [turnOpen, setTurnOpen] = useState(false);
  const [barWidth, setBarWidth] = useState(0);
  const [said, setSaid] = useState("");
  const turnOpenRef = useRef(false);
  turnOpenRef.current = turnOpen;
  // The type handle in the gutter: where it was when its menu opened, so the menu keeps its anchor.
  const handleBtn = useRef<HTMLButtonElement>(null);
  const [handleAt, setHandleAt] = useState<{ top: number; left: number } | null>(null);
  const handleOpenRef = useRef(false);
  handleOpenRef.current = !!handleAt;

  /** Whether focus is on the editor's own chrome — the bar, or the Turn into
   *  menu it opened — so the text's selection still stands while it's used. */
  const onChrome = (): boolean => {
    const a = activeInside() ?? (document.activeElement as HTMLElement | null);
    if (!a) return false;
    return !!bar.current?.contains(a) || !!btnBar.current?.contains(a) || ((turnOpenRef.current || styleOpenRef.current || handleOpenRef.current) && !!a.closest?.('[role="menu"]'));
  };

  const say = (text: string) => {
    setSaid("");
    requestAnimationFrame(() => setSaid(text));
  };

  const send = () => {
    frame.current = 0;
    const blocks = pending.current;
    if (!blocks) return last.current;
    pending.current = null;
    const md = serializeMarkdown(blocks, source.current ?? undefined);
    if (md !== last.current) {
      last.current = md;
      echoes.current.push(md);
      if (echoes.current.length > 32) echoes.current.shift();
      change.current(md);
    }
    return md;
  };

  useImperativeHandle(ref, () => ({ focus: () => editor.current?.focus(true), flush: send }), []);

  // Keyed by the handles themselves: a new list of the same people draws nothing again.
  const handleKey = people ? people.map((p) => p.handle.toLowerCase()).sort().join(" ") : null;
  const handles = useMemo(() => (handleKey === null ? undefined : new Set(handleKey.split(" ").filter(Boolean))), [handleKey]);

  useLayoutEffect(() => {
    const el = host.current!;
    const parsed = parseMarkdown(value);
    source.current = parsed.source;
    const ed = new Editor(el, {
      blocks: parsed.blocks,
      readOnly: !!disabled,
      assetUrl,
      mentions: handles,
      notice: (m) => notice?.(m),
      onChange: (blocks) => {
        // Serialized once a frame, however fast the typing.
        pending.current = blocks;
        if (!frame.current) frame.current = requestAnimationFrame(send);
      },
      // While the chrome has focus, what it acts on stays as it was.
      onState: (s) => {
        if (!s.focused && onChrome()) return;
        setSt(s);
      },
    });
    editor.current = ed;
    const blur = () => send();
    el.addEventListener("blur", blur);
    // Focus leaving the chrome for somewhere else ends the selection's hold.
    const out = () =>
      requestAnimationFrame(() => {
        if (editor.current && !onChrome()) setSt(editor.current.state());
      });
    const w = wrap.current!;
    w.addEventListener("focusout", out);
    return () => {
      el.removeEventListener("blur", blur);
      w.removeEventListener("focusout", out);
      cancelAnimationFrame(frame.current);
      send();
      ed.destroy();
      editor.current = null;
      el.textContent = "";
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A value from outside (a reload, Discard) replaces the content. One we
  // sent coming back late — a busy parent renders a frame or two behind the
  // typing — is never one: taking it would undo what was typed since.
  useEffect(() => {
    if (value === last.current) echoes.current = [];
    if (value === last.current || pending.current || echoes.current.includes(value)) return;
    echoes.current = [];
    last.current = value;
    const parsed = parseMarkdown(value);
    source.current = parsed.source;
    editor.current?.setBlocks(parsed.blocks);
  }, [value]);

  const firstAssets = useRef(assetUrl);
  useEffect(() => {
    if (assetUrl !== firstAssets.current) editor.current?.setAssetUrl(assetUrl);
    firstAssets.current = assetUrl;
  }, [assetUrl]);

  useEffect(() => {
    editor.current?.setReadOnly(!!disabled);
  }, [disabled]);

  const firstHandles = useRef(handles);
  useEffect(() => {
    if (handles !== firstHandles.current) editor.current?.setMentions(handles);
    firstHandles.current = handles;
  }, [handles]);

  // `@` offers people and agents, as the comment field does: those not yet named here.
  const [who, setWho] = useState(0);
  const [hush, setHush] = useState<string | null>(null);
  const at = st?.focused && st.at && people ? st.at : null;
  const atKey = at ? `${at.b}:${at.from}` : null;
  const matches = useMemo(() => {
    if (!at || !people) return [];
    const named = new Set((editor.current?.value ?? []).flatMap((b) => (b.runs ?? []).map((r) => r.text)).join(" ").match(/@[a-zA-Z0-9-]+/g)?.map((h) => h.slice(1).toLowerCase()) ?? []);
    const typed = at.query.toLowerCase();
    return matchMentionables(at.query, people.filter((p) => p.handle.toLowerCase() === typed || !named.has(p.handle.toLowerCase())));
  }, [at?.query, atKey, people]); // eslint-disable-line react-hooks/exhaustive-deps
  const whoOpen = !!at && matches.length > 0 && hush !== atKey;
  useEffect(() => setWho(0), [at?.query]);
  const choose = (m: Mentionable) => {
    if (!at) return;
    editor.current?.mention(m.handle, at);
  };

  // The slash menu follows what's typed after `/`.
  useEffect(() => {
    if (!st) return;
    if (st.slash && st.focused) {
      const box = wrap.current!.getBoundingClientRect();
      setMenu((m) => ({ query: st.slash!.query, top: st.slash!.rect.bottom - box.top + 4, left: st.slash!.rect.left - box.left, via: "slash", active: m?.via === "slash" && m.query === st.slash!.query ? m.active : 0 }));
    } else setMenu((m) => (m?.via === "slash" ? null : m));
  }, [st]);

  // The + menu closes once the line it was opened on has words.
  useEffect(() => {
    if (menu?.via === "plus" && st && (!st.emptyRect || !st.focused)) setMenu(null);
  }, [st]); // eslint-disable-line react-hooks/exhaustive-deps

  const extensions = useSiteExtensions();
  const choices = useMemo(() => (menu ? matchChoices(menu.query, field) : []), [menu, field, extensions]);
  const menuOpen = !!menu && choices.length > 0;
  useEffect(() => editor.current?.setMenuOpen(menuOpen || whoOpen), [menuOpen, whoOpen]);

  // The text field owns the open menu: VoiceOver reads the active row (APG › Combobox).
  useEffect(() => {
    const root = host.current!;
    root.setAttribute("aria-haspopup", "listbox");
    root.setAttribute("aria-expanded", String(menuOpen || whoOpen));
    if (whoOpen) {
      root.setAttribute("aria-controls", `${menuId}-who`);
      root.setAttribute("aria-activedescendant", `${menuId}-who-${who}`);
    } else if (menuOpen) {
      root.setAttribute("aria-controls", menuId);
      root.setAttribute("aria-activedescendant", `${menuId}-${choices[menu!.active]?.id ?? choices[0]!.id}`);
    } else {
      root.removeAttribute("aria-controls");
      root.removeAttribute("aria-activedescendant");
    }
  }, [menuOpen, menu, choices, menuId, whoOpen, who]);

  const pick = (c: Choice) => {
    const ed = editor.current;
    if (!ed) return;
    setMenu(null);
    ed.root.focus({ preventScroll: true });
    ed.insert(c.to, ed.savedSelection ?? undefined);
    say(c.id === "hr" ? "Divider added" : c.id === "button" ? "Button added. Give it a label and a link." : c.to.type === "embed" ? `${c.label} added. Fill in its fields.` : `${c.label} added`);
  };

  // Keys for the open menu, before the editor sees them.
  useEffect(() => {
    const root = host.current!;
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (whoOpen) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          const d = e.key === "ArrowDown" ? 1 : -1;
          setWho((w) => (w + d + matches.length) % matches.length);
        } else if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          e.stopImmediatePropagation();
          choose(matches[who] ?? matches[0]!);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setHush(atKey);
        }
        return;
      }
      // Return confirming a composition is the input method's, not the menu's.
      if (!menu || choices.length === 0) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setMenu({ ...menu, active: (menu.active + d + choices.length) % choices.length });
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopImmediatePropagation();
        pick(choices[menu.active] ?? choices[0]!);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
      }
    };
    root.addEventListener("keydown", key, true);
    return () => root.removeEventListener("keydown", key, true);
  });

  const focused = !!st?.focused || onChrome() || !!linking;
  const box = wrap.current?.getBoundingClientRect();
  const showBar = !!box && ((!!st?.selRect && focused && !menu) || !!linking);

  // The floating bar sits centred over the selection, kept inside the editor,
  // and flips below it when the selection is near the top of what's showing.
  useLayoutEffect(() => {
    if (showBar && bar.current) {
      const w = bar.current.offsetWidth;
      if (w !== barWidth) setBarWidth(w);
    }
  });
  let place: { top: number; left: number; below: boolean } | null = null;
  if (showBar && box && st?.selRect) {
    const r = st.selRect;
    const view = wrap.current!.closest(".ed__scroll")?.getBoundingClientRect().top ?? 0;
    const below = coarse || r.top - Math.max(0, view) < u(44);
    const w = barWidth || u(200);
    place = { top: (below ? r.bottom + u(6) : r.top) - box.top, left: Math.max(0, Math.min(box.width - w, r.left - box.left + r.width / 2 - w / 2)), below };
  }

  const backToText = () => {
    const ed = editor.current;
    if (ed?.savedSelection) ed.restore(ed.savedSelection);
    else ed?.focus(false);
  };
  const toolbar = useRoving(bar, backToText, turnOpen);

  // The bar closing takes its menu with it, and its tab stop goes back to the start.
  useEffect(() => {
    if (!showBar) {
      setTurnOpen(false);
      toolbar.reset();
    }
  }, [showBar]); // eslint-disable-line react-hooks/exhaustive-deps

  // A picked button's bar: its label, link and style, under it.
  const picked = st?.button && (st.focused || onChrome() || styleOpen) && box ? st.button : null;
  const [btn, setBtn] = useState<{ key: string; text: string; target: string; intent: ButtonIntent } | null>(null);
  useEffect(() => {
    if (!picked) {
      setBtn(null);
      setStyleOpen(false);
    } else if (picked.block.key !== btn?.key) setBtn({ key: picked.block.key, text: picked.block.text ?? "", target: picked.block.target ?? "", intent: picked.block.intent ?? "primary-convert" });
  }, [picked?.block.key, !!picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const setButton = (patch: Partial<{ text: string; target: string; intent: ButtonIntent }>) => {
    if (!picked || !btn) return;
    const next = { ...btn, ...patch };
    setBtn(next);
    editor.current?.updateButton(picked.index, patch);
  };
  /** Back to the words, on the line after the button. */
  const afterButton = () => {
    const ed = editor.current;
    if (!ed || !picked) return;
    ed.restore({ anchor: { b: picked.index + 1, o: 0 }, focus: { b: picked.index + 1, o: 0 } });
  };
  const styleItems: MenuItem[] = BUTTON_STYLES.map((x) => ({
    label: x.label,
    checked: btn?.intent === x.intent,
    onSelect: () => {
      setStyleOpen(false);
      setButton({ intent: x.intent });
      say(`Style: ${x.label}`);
    },
  }));

  // A picked embed's fields, under it, as a button's are.
  const embedBar = useRef<HTMLDivElement>(null);
  const pickedEmbed = st?.embed && (st.focused || !!(activeInside() && embedBar.current?.contains(activeInside()!))) && box ? st.embed : null;
  const embedDef = pickedEmbed ? siteBlocks.get(pickedEmbed.block.component ?? "") : undefined;
  const [emb, setEmb] = useState<{ key: string; props: Record<string, unknown> } | null>(null);
  useEffect(() => {
    if (!pickedEmbed) setEmb(null);
    else if (pickedEmbed.block.key !== emb?.key) setEmb({ key: pickedEmbed.block.key, props: { ...(pickedEmbed.block.props ?? {}) } });
  }, [pickedEmbed?.block.key, !!pickedEmbed]); // eslint-disable-line react-hooks/exhaustive-deps
  const setProp = (key: string, value: unknown) => {
    if (!pickedEmbed || !emb) return;
    const props = { ...emb.props };
    if (value === "" || value === undefined) delete props[key];
    else props[key] = value;
    setEmb({ ...emb, props });
    editor.current?.updateEmbed(pickedEmbed.index, props);
  };
  const afterEmbed = () => {
    const ed = editor.current;
    if (!ed || !pickedEmbed) return;
    ed.restore({ anchor: { b: pickedEmbed.index + 1, o: 0 }, focus: { b: pickedEmbed.index + 1, o: 0 } });
  };

  const plus = !field && st?.emptyRect && st.focused && !menu && box ? { top: st.emptyRect.top - box.top, left: st.emptyRect.left - box.left } : null;
  const kind = TURN.find((c) => c.id === st?.kind) ?? TURN[0]!;
  // The caret's block shows what it is where the + would be, and turns into another kind from there.
  const handle = handleAt ?? (!field && st?.block && st.focused && !menu && !picked && box ? { top: st.block.rect.top - box.top + (st.block.line - u(24)) / 2, left: st.block.rect.left - box.left } : null);

  const openLink = () => {
    const ed = editor.current;
    const sel = ed?.selection() ?? ed?.savedSelection;
    if (!ed || !sel) return;
    setLinking({ sel, href: st?.href ?? "" });
  };

  useEffect(() => {
    const root = host.current!;
    const key = (e: KeyboardEvent) => {
      // ⌘S saves what's typed, not what was sent at the last frame.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") send();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        e.stopPropagation();
        openLink();
      }
      // To the toolbar from the text, as in a word processor.
      if (((e.altKey && e.key === "F10") || (e.ctrlKey && e.key === "F5")) && toolbar.enter()) e.preventDefault();
    };
    root.addEventListener("keydown", key);
    return () => root.removeEventListener("keydown", key);
  });

  /** A bar button used from the keyboard keeps the keyboard on the bar. */
  const keep = (fn: () => void) => () => {
    const a = activeInside();
    fn();
    if (a && bar.current?.contains(a)) a.focus({ preventScroll: true });
  };
  const applyLink = (href: string | null) => {
    const ed = editor.current;
    if (!ed || !linking) return;
    const clean = href?.trim() ?? "";
    ed.link(clean === "" ? null : normalizeHref(clean), linking.sel);
    setLinking(null);
    say(clean === "" ? "Link removed" : "Link added");
  };

  const turnItems: MenuItem[] = TURN.map((c) => ({
    label: c.label,
    icon: c.icon(),
    checked: st?.kind === c.id,
    hint: c.key,
    onSelect: () => {
      const ed = editor.current;
      setTurnOpen(false);
      setHandleAt(null);
      if (!ed) return;
      const sel = ed.savedSelection;
      if (sel) ed.restore(sel);
      ed.turnInto(c.to as TurnInto, sel ?? undefined);
      say(`Turned into ${c.label}`);
    },
  }));

  const barBody = linking ? (
    <LinkForm
      href={linking.href}
      existing={!!st?.href}
      onChange={(href) => setLinking({ ...linking, href })}
      onApply={applyLink}
      onCancel={() => {
        const sel = linking.sel;
        setLinking(null);
        editor.current?.restore(sel);
      }}
      onBlur={() => setTimeout(() => setLinking((l) => (l === linking ? null : l)), 150)}
    />
  ) : (
    <>
      <button ref={turnBtn} type="button" className="kbe-bar__btn kbe-bar__text" aria-haspopup="menu" aria-expanded={turnOpen} aria-label={`Block type: ${kind.label}`} {...toolbar.roving()} onClick={() => setTurnOpen((o) => !o)}>
        {kind.label}
        <ChevronDown size={12} />
      </button>
      <span className="kbe-bar__sep" aria-hidden="true" />
      <MarkButtons marks={st?.marks ?? {}} roving={toolbar.roving} onToggle={(m) => keep(() => editor.current?.toggle(m))()} onLink={openLink} />
    </>
  );

  return (
    <div ref={wrap} className={`kbe${field ? " kbe--field" : ""}${className ? ` ${className}` : ""}${disabled ? " is-disabled" : ""}`}>
      <div ref={host} className="kbe__doc" aria-label={label} style={placeholder ? ({ "--ph": JSON.stringify(placeholder) } as React.CSSProperties) : undefined} />
      {showBar && (
        <div
          ref={bar}
          className={`kbe-bar${place?.below ? " is-below" : ""}`}
          role="toolbar"
          aria-label="Format"
          style={place ? { top: place.top, left: place.left } : linking && box ? { top: 0, left: 0 } : undefined}
          onKeyDown={toolbar.onKeyDown}
          onMouseDown={(e) => {
            // Keep the selection in the text while the bar is used.
            if (!(e.target as HTMLElement).closest("input")) e.preventDefault();
          }}
        >
          {barBody}
        </div>
      )}
      <Menu items={turnItems} open={turnOpen && showBar} onClose={() => setTurnOpen(false)} anchor={turnBtn} prefer="bottom" align="start" label="Block type" returnFocus={false} />
      {picked && btn && box && !disabled && (
        <div
          ref={btnBar}
          className="kbe-bar kbe-bar--button is-below"
          role="group"
          aria-label="Button"
          style={{ top: picked.rect.bottom - box.top + u(6), left: Math.max(0, Math.min(box.width - u(490), picked.rect.left - box.left)) }}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !styleOpen) {
              e.preventDefault();
              e.stopPropagation();
              afterButton();
            } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
              e.preventDefault();
              afterButton();
            }
          }}
        >
          {/* Each control under a small caption, so the words, the link and the style read apart. */}
          <label className="kbe-field">
            <span className="kbe-field__label">Label</span>
            <input className="kbe-bar__input kbe-bar__input--label" placeholder="Explore pricing" value={btn.text} onChange={(e) => setButton({ text: e.target.value })} autoFocus={btn.text === ""} enterKeyHint="next" />
          </label>
          <LinkField id={`${menuId}-link`} value={btn.target} onChange={(target) => setButton({ target })} onPicked={(target) => say(`Link: ${target}`)} />
          <div className="kbe-field">
            <span className="kbe-field__label" id={`${menuId}-style`}>Style</span>
            <button ref={styleBtn} type="button" className="kbe-bar__btn kbe-bar__text kbe-field__pick" aria-haspopup="menu" aria-expanded={styleOpen} aria-labelledby={`${menuId}-style ${menuId}-style-v`} onClick={() => setStyleOpen((o) => !o)}>
              <span id={`${menuId}-style-v`}>{BUTTON_STYLES.find((x) => x.intent === btn.intent)?.label}</span>
              <ChevronDown size={12} />
            </button>
          </div>
        </div>
      )}
      {pickedEmbed && emb && embedDef && (embedDef.fields?.length ?? 0) > 0 && box && !disabled && (
        <div
          ref={embedBar}
          className="kbe-bar kbe-bar--button kbe-bar--embed is-below"
          role="group"
          aria-label={embedDef.label}
          style={{ top: pickedEmbed.rect.bottom - box.top + u(6), left: Math.max(0, Math.min(box.width - u(490), pickedEmbed.rect.left - box.left)) }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              afterEmbed();
            } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
              e.preventDefault();
              afterEmbed();
            }
          }}
        >
          {embedDef.fields!.map((f, i) => (
            <EmbedField key={f.key} id={`${menuId}-f-${i}`} field={f} value={emb.props[f.key]} first={i === 0} onChange={(v) => setProp(f.key, v)} />
          ))}
        </div>
      )}
      <Menu items={styleItems} open={styleOpen && !!picked} onClose={() => setStyleOpen(false)} anchor={styleBtn} prefer="bottom" align="end" label="Button style" returnFocus />
      {handle && !plus && (
        <Tip text={`${kind.label}: Change type`}>
          {(tip) => (
            <button
              {...tip}
              ref={handleBtn}
              type="button"
              className="kbe-plus kbe-handle"
              tabIndex={-1}
              aria-haspopup="menu"
              aria-expanded={!!handleAt}
              aria-label={`Block type: ${kind.label}`}
              style={{ top: handle.top, left: handle.left }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setHandleAt((h) => (h ? null : handle))}
            >
              {kind.icon()}
            </button>
          )}
        </Tip>
      )}
      <Menu items={turnItems} open={!!handleAt}
        onClose={() => {
          setHandleAt(null);
          backToText();
        }} anchor={handleBtn} prefer="bottom" align="start" label="Block type" returnFocus={false} />
      {plus && (
        <Tip text="Add a block  /">
          {(tip) => (
            <button
              {...tip}
              type="button"
              className="kbe-plus"
              tabIndex={-1}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              style={{ top: plus.top, left: plus.left }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setMenu({ query: "", top: plus.top + u(28), left: plus.left, via: "plus", active: 0 })}
            >
              <Plus size={12} />
            </button>
          )}
        </Tip>
      )}
      {menuOpen && (
        <div
          id={menuId}
          className="kbe-menu"
          role="listbox"
          aria-label="Blocks"
          style={{ top: menu!.top, left: menu!.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {choices.map((c, i) => (
            <button
              key={c.id}
              id={`${menuId}-${c.id}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={i === menu!.active}
              className={`kbe-menu__item${i === menu!.active ? " is-active" : ""}`}
              onMouseEnter={() => setMenu({ ...menu!, active: i })}
              onClick={() => pick(c)}
            >
              <span className="kbe-menu__icon" aria-hidden="true">
                {c.icon()}
              </span>
              <span className="kbe-menu__label">{c.label}</span>
              {c.hint && (
                <span className="kbe-menu__hint" aria-hidden="true">
                  {c.hint}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {whoOpen && box && (
        <ul
          id={`${menuId}-who`}
          className="kbe-menu kbe-who"
          role="listbox"
          aria-label="People and agents"
          style={{ top: at!.rect.bottom - box.top + u(4), left: Math.max(0, Math.min(box.width - u(240), at!.rect.left - box.left - u(8))) }}
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
        >
          {matches.map((m, i) => (
            <li
              key={m.handle}
              id={`${menuId}-who-${i}`}
              role="option"
              aria-selected={i === who}
              className={`kbe-menu__item mfield__option${i === who ? " is-active" : ""}`}
              onMouseEnter={() => setWho(i)}
              onClick={() => choose(m)}
            >
              <Face handle={m.handle} name={m.name} agent={!!m.agent} small />
              <span className="mfield__name">{m.name}</span>
              <span className="mfield__handle">@{m.handle}</span>
            </li>
          ))}
        </ul>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
    </div>
  );
});

export { normalizeHref };

/** One of an embed's fields in its bar, under its caption like a button's. */
function EmbedField({ id, field, value, first, onChange }: { id: string; field: BlockField; value: unknown; first: boolean; onChange: (value: unknown) => void }) {
  const text = value === undefined || value === null ? "" : String(value);
  const type = field.type ?? "text";
  if (type === "link") return <LinkField id={id} label={field.label} value={text} onChange={(v) => onChange(v)} {...(field.placeholder ? { placeholder: field.placeholder } : {})} />;
  if (type === "boolean") {
    return (
      <label className="kbe-field kbe-field--check">
        <span className="kbe-field__label">{field.label}</span>
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked ? true : undefined)} />
      </label>
    );
  }
  if (type === "select") {
    const options = (field.options ?? []).map((o) => (typeof o === "string" ? { value: o, label: o } : o));
    return (
      <label className="kbe-field">
        <span className="kbe-field__label">{field.label}</span>
        <select className="kbe-bar__input" value={text} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (type === "longtext") {
    return (
      <label className="kbe-field kbe-field--wide">
        <span className="kbe-field__label">{field.label}</span>
        <textarea className="kbe-bar__input kbe-bar__area" rows={3} placeholder={field.placeholder} value={text} autoFocus={first && text === ""} onChange={(e) => onChange(e.target.value)} />
      </label>
    );
  }
  return (
    <label className="kbe-field">
      <span className="kbe-field__label">{field.label}</span>
      <input
        className="kbe-bar__input"
        type={type === "number" ? "number" : "text"}
        inputMode={type === "number" ? "decimal" : undefined}
        placeholder={field.placeholder}
        value={text}
        autoFocus={first && text === ""}
        enterKeyHint="next"
        onChange={(e) => {
          const v = e.target.value;
          if (type !== "number") return onChange(v);
          const n = Number(v);
          onChange(v === "" ? undefined : Number.isFinite(n) ? n : v);
        }}
      />
    </label>
  );
}
