// What a site's own code adds besides tabs, kept where Outboard's own
// pieces read it: pages in Settings, commands in ⌘K and
// block types in the editor. site-mods.tsx fills these from
// `defineOutboard`; Settings, the palette and the editor draw them. Each list
// is small and only grows once, as the site's code loads, so a plain list
// with a version to subscribe to is enough.

import { Component, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { BlockDef, CommandDef, SettingsPageProps } from "../mods/index.js";

/** A part of the site's code that throws says so in its place; the dock stays. */
export class SiteBoundary extends Component<{ what: string; children: ReactNode }, { error: string | null }> {
  override state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown): { error: string } {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  override componentDidCatch(e: unknown): void {
    console.error(`[outboard] ${this.props.what} in outboard/mods/ failed:`, e);
  }
  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty">
        <p>
          {this.props.what} hit an error: {this.state.error}
        </p>
      </div>
    );
  }
}

/** A Settings page the site added, as Outboard keeps it. */
export interface SitePage {
  id: string;
  label: string;
  detail?: string;
  icon?: ReactNode;
  Page: ComponentType<SettingsPageProps>;
  /** Shown to everyone signed in, read-only for those who don't manage Outboard; else only to those who do. */
  everyone: boolean;
}

let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
/** Drawn again when the site's code adds something. */
export const useSiteExtensions = (): number => useSyncExternalStore(subscribe, () => version);

export const sitePages: SitePage[] = [];
export const siteCommands: CommandDef[] = [];
export const siteBlocks = new Map<string, BlockDef>();

export function addSitePage(page: SitePage): void {
  if (sitePages.some((p) => p.id === page.id)) return;
  sitePages.push(page);
  changed();
}

export function addSiteCommand(command: CommandDef): void {
  if (siteCommands.some((c) => c.id === command.id)) return;
  siteCommands.push(command);
  changed();
}

export function addSiteBlock(block: BlockDef): void {
  if (siteBlocks.has(block.component)) return;
  siteBlocks.set(block.component, block);
  changed();
}
