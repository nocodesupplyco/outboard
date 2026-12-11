// A site's own additions to Outboard, kept in its own repository: an example
// to copy from. Outboard builds the folder `outboard/mods/` with esbuild.
// Here: a tab in the dock, which `ui.tabs` in outboard.json can order, rename
// or leave out like Outboard's own; a page in Settings whose choices one of
// the site's own pages reads (`/analytics` here: put a page of yours in its
// place); commands in ⌘K; and a block type for the editor, a callout, which
// the site's own templates render.

import { Button, defineOutboard, draftMessage, Item, Section, type SettingsPageProps, useSiteSetting, usePage, useSession } from "@nocodesupplyco/outboard/mods";

const STEPS = [
  { title: "Proofread this page", ask: "proofread this page for spelling, grammar and tone, and fix what you find" },
  { title: "Check every link on this page", ask: "check every link on this page and tell me which are broken" },
  { title: "Write the page's description", ask: "write a meta description for this page, under 155 characters" },
];

function LaunchChecklist() {
  const session = useSession();
  const page = usePage();
  // What Settings › Analytics saved, read where the site's code needs it.
  const analytics = (useSiteSetting("analytics") ?? {}) as AnalyticsSettings;
  if (!session) return null;
  const canAsk = session.user.can.edit;
  return (
    <>
      <Section title={session.release.live ? "Live site" : session.release.name}>
        <Item title={page.title || page.path} detail={page.path} />
      </Section>
      <Section title="Before launch">
        {STEPS.map((s) => (
          <Item key={s.title} title={s.title} onClick={canAsk ? () => draftMessage(`@claude ${s.ask}`) : undefined} />
        ))}
      </Section>
      <Section title="After launch">
        <Item title="Watch the traffic" detail={`Analytics, ${RANGES.find((r) => r.id === (analytics.range ?? "30"))!.label.toLowerCase()}`} onClick={() => location.assign("/analytics")} />
      </Section>
      {canAsk && (
        <p style={{ padding: "0 12px" }}>
          <Button onClick={() => draftMessage("@claude go through the launch checklist for this page")}>Ask for all of it</Button>
        </p>
      )}
    </>
  );
}

/** What the Analytics page saves: what /analytics opens on. */
interface AnalyticsSettings {
  range?: "30" | "90" | "365";
  conversions?: boolean;
}

const RANGES = [
  { id: "30", label: "Last 30 days" },
  { id: "90", label: "Last 90 days" },
  { id: "365", label: "This year" },
] as const;

function AnalyticsSettingsPage({ value, save, canSave }: SettingsPageProps) {
  const v = (value ?? {}) as AnalyticsSettings;
  const range = v.range ?? "30";
  return (
    <>
      <Section title="Opens on">
        {RANGES.map((r) => (
          <Item key={r.id} title={r.label} hint={range === r.id ? "✓" : " "} onClick={canSave ? () => save({ ...v, range: r.id }) : undefined} />
        ))}
      </Section>
      <Section title="Admins">
        <Item title="Show conversions" detail={v.conversions === false ? "Hidden from everyone" : "Shown to admins"} hint={v.conversions === false ? "Off" : "On"} onClick={canSave ? () => save({ ...v, conversions: v.conversions === false }) : undefined} />
      </Section>
    </>
  );
}

const chart = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 3v18h18" />
    <path d="m19 9-5 5-4-4-3 3" />
  </svg>
);

defineOutboard({
  settings: [{ id: "analytics", label: "Analytics", detail: "What the team's analytics page shows", icon: chart, Page: AnalyticsSettingsPage }],
  commands: [
    { id: "open-analytics", label: "Open analytics", detail: "The team's traffic, behind sign-in", icon: chart, keywords: ["Traffic", "Visitors", "Stats", "Dashboard"], when: () => location.pathname !== "/analytics", run: () => location.assign("/analytics") },
    { id: "proofread", label: "Proofread this page", detail: "Ask @claude in the chat", keywords: ["Spelling", "Grammar", "Typos"], run: () => draftMessage("@claude proofread this page for spelling, grammar and tone, and fix what you find") },
  ],
  blocks: [
    {
      component: "callout",
      label: "Callout",
      description: "A note or a warning set apart from the text",
      fields: [
        { key: "tone", label: "Tone", type: "select", options: [{ value: "note", label: "Note" }, { value: "warning", label: "Warning" }] },
        { key: "title", label: "Title", placeholder: "Good to know" },
        { key: "text", label: "Text", type: "longtext", placeholder: "What the reader should notice." },
      ],
      defaults: { tone: "note" },
    },
  ],
  tabs: [
    {
      id: "launch",
      label: "Launch checklist",
      key: "L",
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 11 3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
      ),
      Panel: LaunchChecklist,
    },
  ],
});
