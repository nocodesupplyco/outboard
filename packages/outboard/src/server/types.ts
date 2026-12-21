// The formats Outboard shares with the overlay and agents (docs/outboard/contracts.md §1).
// Pure types: the overlay imports this file too, so nothing here touches node.

import type { PageProblem } from "./problems.js";
import type { Theme } from "./theme.js";
import type { UiConfig } from "./ui.js";
import type { ReleaseHue } from "./hues.js";
import type { Schedule } from "./schedule.js";
import type { Trigger } from "./triggers.js";
import type { Structure } from "./structure.js";

export interface SiteSettings {
  name: string;
  url: string;
  /** The site's logo on the sign-in page: a path the site serves or an https URL, or one for each colour scheme. */
  logo?: SiteLogo;
}

export type SiteLogo = string | { light: string; dark: string };

export interface AgentConfig {
  id: string;
  name: string;
  context: string;
  skills: string[];
  /** Who works its queue (contracts §7): `builtin` — Outboard itself, with
   *  the writer model's key, no developer needed; `session` — a connected
   *  Claude Code session over MCP. Default: builtin when the writer is set
   *  up, else session. */
  runtime?: "builtin" | "session";
  /** The site's default agent: the one Outboard's own jobs go to —
   *  Suggest's quick model and voice, QA, auto-tags, a new page's request —
   *  and the first a session lists. One agent at most; none marked: the
   *  first. Settings shows the choice once there are two. */
  default?: boolean;
  /** Its thinking model: the model the built-in agent runs on — the site owner's pick. Default: the writer's. */
  model?: string;
  /** Its quick model: a mention pinned to a part of a page's
   *  content is put to it first, for one turn on that block alone. A clear,
   *  simple change — words, a line or a block taken out, a block moved, a
   *  button's intent — is made there and then; anything else goes to the
   *  thinking model as before. A writer's model id, or `off` for no quick
   *  path. Unset: the writer's quick model. */
  quickModel?: string;
  /** Its face: one of AGENT_ICONS, drawn on its colour, or a
   *  picture — a file in `avatars/` beside users.json, named
   *  `<id>-<hash>.<webp|png>`, as a person's is. Unset: the robot. */
  avatar?: string;
  /** Every key minted for it before this ISO time is refused: an
   *  admin's End its keys, or the line written by hand. */
  tokensFrom?: string;
  /** Its handles before, as a person's `formerly`: an
   *  agent's handle can be edited, and every record that names an old one —
   *  a comment it wrote, a mention, a thread's request, a key minted for
   *  it — reads as the agent it is now. Nobody else may take one. */
  formerly?: string[];
}

/** The beings an agent's face can be: Lucide's names, drawn by the
 *  overlay. A name not listed here reads as unset. */
export const AGENT_ICONS = ["bot", "sparkles", "brain", "smile", "laugh", "meh", "ghost", "drama", "cat", "dog", "panda", "rabbit", "squirrel", "rat", "bird", "origami", "turtle", "fish", "shrimp", "snail", "bug", "worm", "baby", "user-round"] as const;
export type AgentIcon = (typeof AGENT_ICONS)[number];

/** What an agent may change for a request: corpus content only, or content and code. */
export type AgentAllowance = "content" | "anything";

/** A role (contracts §7): what its people can do, and what their
 *  mentions can trigger. Everything still lands on a draft; `publish` is
 *  the review — a release ships only when someone whose role allows it
 *  publishes it. */
export interface RoleConfig {
  label: string;
  /** Edit text in place and in the content editor; start releases. */
  edit: boolean;
  /** What a mention of an agent asks for: nothing (a mention only), corpus
   *  content only, or anything (content and code). */
  agent: "none" | AgentAllowance;
  /** Publish a release (merge it into the live site). */
  publish: boolean;
  /** Settings, agent tokens, and deleting anyone's comments. */
  manage: boolean;
}

export interface OutboardConfig {
  $schema: "outboard/v0.1";
  site: SiteSettings;
  agents: AgentConfig[];
  roles: Record<string, RoleConfig>;
  tags: string[];
  /** The writer's standing instructions, where the site changed them from
   *  Outboard's own: unset follows the default. Edited in Settings. */
  prompts?: Prompts;
  /** The base tokens the site changed from Outboard's own: unset follows the default. */
  theme?: Theme;
  /** Work an agent does from saved words: each run is a message in
   *  the release's chat that mentions its agent, as a person's would. */
  tasks?: TaskConfig[];
  /** How the site's developers shape Outboard's interface: `ui.content`, the Content panel's sections. */
  ui?: UiConfig;
  /** What the site's own Settings pages saved, by page id: words and choices, never a key. */
  siteSettings?: Record<string, unknown>;
  /** The site's own folders of Markdown, edited as entries: written
   *  in the file as an object by name, `{ "blog": { "path": "src/content/blog" } }`. */
  collections?: SiteCollectionConfig[];
}

/** One folder of Markdown files the content editor opens as entries. */
export interface SiteCollectionConfig {
  /** Its name, and the first part of its entries' ids: `blog` → `blog/hello`. */
  name: string;
  /** Repo-relative folder: `src/content/blog`. */
  path: string;
  label: string;
  /** Where an entry's page is, `:slug` its file's name: `/blog/:slug`. */
  route?: string;
  fields?: Record<string, FieldSpecLike>;
}

/** A task (contracts §1): a name, the words an agent is sent, and
 *  which agent. Run now posts them to the release's chat as whoever pressed
 *  it; a schedule posts them to General updates as its owner. */
export interface TaskConfig {
  /** Lowercase words and hyphens, unique among the site's tasks. */
  id: string;
  name: string;
  prompt: string;
  /** An agent's id from `agents`. */
  agent: string;
  /** When it runs on its own: its words go to General updates as `owner`. */
  schedule?: Schedule;
  /** Or after something happens: its words answer it as `owner`. */
  on?: Trigger;
  /** Whose message a scheduled or triggered run is: whoever made the task, for good. Their role bounds it. */
  owner?: string;
  /** When its schedule or trigger was last set, or it was turned back on: slots and events before it never run it. */
  since?: string;
  /** Turned off: it keeps its schedule or trigger and runs nothing on its own; Run now still runs it. */
  paused?: boolean;
}

/** The prompts a site can change: QA's proofreading, the
 *  auto-tagger and Edit mode's suggested rewrites. Each is the judgement only; the reply's format is Outboard's.
 *  `qaDescription` is the line the QA sheet shows people about what a check
 *  looks for, edited beside QA's prompt so the two tell the same story. */
export type PromptId = "qa" | "qaDescription" | "tagging" | "rewrites";
export type Prompts = Partial<Record<PromptId, string>>;

/** GET /api/settings (contracts §5): the agents, whole, and each prompt's words beside Outboard's own. */
export interface EditableSettings {
  agents: AgentConfig[];
  prompts: Record<PromptId, { value: string; default: string; custom: boolean }>;
  /** outboard.json's theme as it stands; Settings edits all but `font`. */
  theme: Theme;
  /** The site's own tasks. */
  tasks: TaskConfig[];
  /** What the site's own Settings pages saved, by page id. */
  siteSettings: Record<string, unknown>;
  /** What an agent's form offers as its thinking and quick models,
   *  and whether the writer is set up on this server. */
  models?: { thinking: ModelChoices; quick: ModelChoices };
}

export interface ModelChoices {
  /** The provider's name: "Claude". */
  name: string;
  /** The role's own model: what an agent with none set uses. */
  model: string;
  ready: boolean;
  /** The variable that sets it up, for a line saying so. */
  keyVar: string;
  /** What the server still needs when the key is set and the model can't be called, as a sentence to show. */
  needs?: string;
  models: { id: string; name: string }[];
}

/** A session someone signed out of. */
export interface EndedSession {
  id: string;
  /** When the session would have expired: past it, the entry is dropped. */
  until: string;
}

export interface User {
  email: string;
  name: string;
  handle: string;
  role: string;
  /** Everything issued to them before this ISO time is refused: Claude Code
   *  tokens, sessions and sign-in links an admin copied. */
  tokensFrom?: string;
  /** Sessions they signed out of, each refused until it would have
   *  expired anyway: `{ id, until }`, the session's id and its expiry. */
  sessionsEnded?: EndedSession[];
  /** Their picture: a file in `avatars/` beside users.json, named `<handle>-<hash>.<webp|png>`. */
  avatar?: string;
  /** Their passkeys: public keys, safe in git. */
  passkeys?: Passkey[];
  /** Kinds of notification they turned off: left out of their Inbox on every device. */
  muted?: NotificationKind[];
  /** The theme they picked: Outboard draws in it for them on every device; unset, the site's. */
  theme?: string;
  /** Their settings for each theme they set any on, by theme then setting. */
  themeSettings?: Record<string, Record<string, string>>;
  /** Handles they had before, oldest first: comments, mentions and
   *  every other record that names one reads as them, and nobody else may take one. */
  formerly?: string[];
}

export interface UsersFile {
  $schema: "outboard-users/v0.1";
  users: User[];
}

/** A saved passkey, as users.json keeps it. */
export interface Passkey {
  /** The credential's id, base64url. */
  id: string;
  /** Its public key: SPKI DER, base64url. */
  key: string;
  /** Its COSE algorithm: -7 (ES256), -8 (Ed25519) or -257 (RS256). */
  alg: number;
  /** What the person calls it — the device it was saved on, as their browser says. */
  name: string;
  /** When it was saved (ISO). */
  added: string;
}

/** The public view of a user: no email. */
export interface PublicUser {
  handle: string;
  name: string;
  role: string;
  /** Their picture's file name, served at `/outboard/api/avatars/<avatar>`. */
  avatar?: string;
  /** Handles they had before: taken, so the overlay says so before a save does. */
  formerly?: string[];
}

/** A person as Settings' Users page edits them: an admin's view, with the email. */
export interface UserEntry {
  email: string;
  name: string;
  handle: string;
  role: string;
  avatar?: string;
  /** How many passkeys they've saved. */
  passkeys?: number;
  /** Handles they had before: still theirs, so nobody else can take one. */
  formerly?: string[];
  /** Their handle before an edit in Settings: sent with a renamed
   *  person so their entry keeps its passkeys and picture. Never stored. */
  was?: string;
}

/** Selected words (W3C TextQuoteSelector over whitespace-collapsed text): the
 *  words, and up to 32 characters either side to tell repeats apart. */
export interface Quote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface Anchor {
  selector: string;
  offset: { x: number; y: number };
  text?: string;
  source?: { file: string; line?: number; column?: number };
  field?: { entry: string; path: string };
  /** The content block the element is, or sits in, when it shows no field
   *  of its own (a card's frame, a picture): `data-block`, and the entry
   *  the block's own fields name. */
  block?: { entry: string; id: string };
  tag?: string;
  classes?: string[];
  /** A comment on selected words, not the whole element. */
  quote?: Quote;
  /** A comment on part of the element: the box dragged out over it, as
   *  fractions of the element's width and height. The pin sits at
   *  its top-right corner (`offset`). */
  area?: { x: number; y: number; w: number; h: number };
  /** Marks drawn in red over the area with ⌥ held: each stroke its
   *  points as x, y pairs, fractions of the area's width and height. Only
   *  with `area`, which is the box round the marks. */
  ink?: number[][];
}

export interface ThreadMeta {
  url?: string;
  viewport?: { width: number; height: number; dpr?: number };
  scroll?: { x: number; y: number };
  browser?: string;
  colorScheme?: "light" | "dark";
  /** What went wrong on the page load the comment was made on:
   *  errors, console.error calls, failed requests, broken images, cleaned of
   *  secrets. For the agent; the UI doesn't show them. */
  problems?: PageProblem[];
  [key: string]: unknown;
}

export type CommentKind = "agent" | "question" | "system";

export interface Comment {
  id: string;
  /** A user handle or an agent id. */
  author: string;
  /** Absent for a person. */
  kind?: CommentKind;
  body: string;
  mentions?: string[];
  attachments?: string[];
  at: string;
  /** When its author last changed its words. Absent: never. */
  edited?: string;
  /** The change an agent's quick turn made for it, so a
   *  page on screen shows it at once. */
  change?: QuickChange;
  /** A task's reply: the task whose words it carries, sent after an event in this thread. */
  task?: { id: string; name: string; event?: string };
  /** Choices an agent's question ends in: two to four short answers; the one a person picks is posted as their reply. */
  options?: string[];
  /** Something on a page a person's reply points at, picked from the
   *  reply box as a comment's pin would mark it; its screenshot is the
   *  reply's last file. */
  ref?: CommentRef;
}

/** A page and an element on it, as a comment's anchor names them. */
export interface CommentRef {
  page: { path: string; title?: string };
  anchor: Anchor;
}

/** A change an agent's quick turn made and Outboard applied: a
 *  block or one of its fields taken out; a block moved to just after
 *  `after` (null: first) among its siblings; a block as edited. */
export type QuickChange =
  | { kind: "remove"; entry: string; id: string; /** One field of the block, not the block: its key. */ field?: string }
  | { kind: "move"; entry: string; id: string; after?: string | null }
  | {
      kind: "edit";
      entry: string;
      id: string;
      /** What a page can show of it at once: each plain line whose words changed, by its key (`title`, `attrs.badge`)… */
      set?: Record<string, string>;
      /** …and each line taken out. */
      drop?: string[];
    };

export type AgentState = "queued" | "working" | "done" | "question";

export interface ThreadAgent {
  id: string;
  state: AgentState;
  requestedBy: string;
  requestedAt: string;
  updatedAt: string;
  /** What the request may change, from the asking person's role (contracts §7). Absent: anything. */
  allow?: AgentAllowance;
  /** The newest reply it read and found nothing to do in: a reply
   *  that names no agent, which the follower answered no. Its
   *  thread shows "Seen by" under that reply. */
  passed?: string;
  /** How the built-in agent's last run spent its time, set with its
   *  final reply: the whole run and each step, in milliseconds. */
  timing?: AgentTiming;
  /** The run that has the thread while it is `working`, as its host
   *  names it: the same run, tried again after its host stopped it, takes
   *  the thread back at once. Absent where runs have no name. */
  run?: string;
  /** Someone stopped the request: a run at work ends at its next turn
   *  and says so; one not yet started never starts. Gone when it is
   *  asked again. */
  stopped?: { by: string; at: string };
}

/** One built-in run's record: `queued` from the request to the start,
 *  `ms` from the start to the final reply, and each step in order — a model
 *  turn (with the tokens it wrote), a tool (`failed` when it answered
 *  with an error), or a wait inside one. */
export interface AgentTiming {
  queued: number;
  /** Of `queued`, the time the run spent on the host's queue, from its
   *  send to its consumer; absent where runs aren't queued. */
  queue?: number;
  ms: number;
  steps: { step: string; ms: number; tokens?: number; failed?: true }[];
  /** How many times the model was asked. */
  turns?: number;
  /** The tokens the whole run used: read fresh (`input`), read from
   *  the cache, written to it, and written by the model (`output`). */
  usage?: AgentUsage;
  /** How the run ended: with its own reply (`done`, `question`), or
   *  because the model declined (`refusal`), it ran out of turns (`turns`)
   *  or tokens (`budget`), repeated one call (`loop`), outgrew what the
   *  model can read (`context`), failed (`error`), or someone stopped
   *  it (`stopped`). */
  end?: "done" | "question" | "refusal" | "turns" | "budget" | "loop" | "context" | "error" | "stopped";
}

export interface AgentUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface Tag {
  name: string;
  /** "agent" for an auto-tag, else the handle of the person who added it. */
  by: string;
}

export interface Thread {
  $schema: "outboard-thread/v0.1";
  /** `<scope>/<number>` */
  id: string;
  scope: string;
  number: number;
  page: { path: string; title?: string };
  anchor: Anchor | null;
  meta: ThreadMeta;
  /** File name beside the thread, or null. */
  screenshot: string | null;
  tags: Tag[];
  comments: Comment[];
  agent: ThreadAgent | null;
  resolved: { by: string; at: string } | null;
  /** A request that is more than a comment: `page` asks for a new page at
   *  `page.path` (the new-page flow), queued for the first agent. */
  request?: { kind: "page" };
  /** A QA finding (contracts §7): the check that raised it, so a re-run
   *  never files the same finding twice. */
  qa?: { check: string; key: string };
  /** Something an agent puts in front of people to review: a
   *  finding, a proposal. It reads in the inbox by its `type`; its
   *  comments are the conversation about it, like any thread's. */
  review?: ReviewItem;
  /** What the message is about, when it was started from somewhere that
   *  says so: `settings`, from Settings › Ask an agent, is about Outboard's
   *  own settings. It grants nothing: what an agent may change is the
   *  asker's role's say. */
  about?: "settings";
  /** A task's run: which task's words its first comment carries. */
  task?: { id: string; name: string; slot?: string; event?: string; draft?: { slug: string; name: string } };
  /** Only in the answer to the comment that asked, never saved:
   *  the change the agent's quick turn made and is about to commit,
   *  so the page shows it before the commit and the reply arrive. */
  coming?: QuickChange;
}

/** A review item (contracts §1). Any agent or tool can post one;
 *  nothing about it is specific to Outboard's own features. `type` picks how
 *  the inbox draws it — a type with no renderer of its own reads by its
 *  blocks, so a new kind of item needs no code. */
export interface ReviewItem {
  /** Namespaced and free: `seo.finding`, `qa.finding`, `content.proposal`. */
  type: string;
  /** The inbox row's first line, and the detail's heading. */
  title: string;
  /** Who it's for: handles and role names. Absent or empty: everyone. */
  to?: string[];
  /** The detail, read in order. */
  blocks: ReviewBlock[];
  /** What a reviewer can do with it, primary first. */
  actions: ReviewAction[];
  /** What a type's own renderer reads; Outboard stores it and never reads it. */
  data?: Record<string, unknown>;
  /** The poster's own id for it: posting the same key again updates the open
   *  item instead of filing another, and leaves a decided one alone. */
  key?: string;
  /** The action someone took, by its label; the item is then done. */
  decided?: { by: string; at: string; label: string } | null;
}

export type ReviewBlock =
  /** Prose, in the comments' light Markdown. */
  | { kind: "text"; text: string }
  /** Words quoted from somewhere: a customer's line, a page's line. */
  | { kind: "quote"; text: string; cite?: string }
  /** Words before and after, drawn as a word diff; `show: "sides"` draws
   *  each whole, as written, one above the other: a change of format,
   *  where a word diff reads as noise. */
  | { kind: "diff"; label?: string; before: string; after: string; show?: "sides" }
  | { kind: "list"; items: string[] }
  /** Label and value pairs: "Asked · 14 times". */
  | { kind: "facts"; items: { label: string; value: string }[] }
  /** A release's changes as the review shows them; `thread` narrows them to one request's. */
  | { kind: "changes"; scope: string; thread?: number };

export type ReviewAction =
  /** Go to a page on the site. */
  | { kind: "page"; path: string; label?: string }
  /** Open a comment. */
  | { kind: "thread"; thread: string; label?: string }
  /** An address outside Outboard, opened in a new tab. */
  | { kind: "link"; href: string; label: string }
  /** Decide, and ask an agent to do it: `ask` is posted on the item as the
   *  person, mentioning `agent` (default: the first), which queues it. */
  | { kind: "agent"; label: string; ask: string; agent?: string }
  /** Decide, and resolve the item: "Dismiss", "Not now". */
  | { kind: "dismiss"; label?: string };

export interface Release {
  $schema: "outboard-release/v0.1";
  slug: string;
  name: string;
  branch: string;
  createdBy: string;
  createdAt: string;
  /** The branch it was started from and publishes into (absent on releases made before it was recorded). */
  base?: string;
  /** The proposed change (pull request) URL, on a hosted store. */
  pr: string | null;
  /** Set when the release was published (merged into the live site). */
  published?: { by: string; at: string } | null;
  /** Set when the release was deleted: it leaves Outboard's lists, its branch and history stay. */
  deleted?: { by: string; at: string } | null;
  /** Its colour, picked when it was made (`hues.ts`); absent on older releases, which draw one from the slug. */
  hue?: ReleaseHue;
  /** Pages added to the release by hand, before or without a change
   *  or a comment on them: paths, in the order they were added. A page it
   *  changed or was commented on is in it anyway. */
  pages?: string[];
  /** The order its pages show in, on the canvas and in Pages: paths,
   *  as someone arranged them. A page not in it follows, in the usual order. */
  order?: string[];
  /** General updates only: each time it published, oldest first.
   *  A comment resolved before one went live with it, and leaves Resolved
   *  for the history under it. */
  publishes?: { by: string; at: string }[];
  /** General updates only, in the session: when their draft's first
   *  change since going live was made; null while nothing is in draft. A
   *  comment resolved before it is live already. Absent: not known. */
  draftSince?: string | null;
  /** An undo: the published releases this one takes back off the
   *  site, newest first. `before`: it rolls the site back to before the
   *  last of them published, so every change since goes too. */
  undoes?: { slugs: string[]; before: boolean };
}

/** A page in a release: what the release did to it, whether it was added by hand, and its open comments. */
export interface ReleasePage {
  path: string;
  status: "added" | "modified" | "deleted" | null;
  kept: boolean;
  comments: number;
}

/** `review`: an agent's review item addressed to me. */
export type NotificationKind = "mention" | "question" | "reply" | "done" | "review";
export const NOTIFICATION_KINDS: readonly NotificationKind[] = ["mention", "question", "reply", "done", "review"];

export interface Notification {
  id: string;
  kind: NotificationKind;
  /** Thread id. */
  thread: string;
  by: string;
  at: string;
  excerpt: string;
}

export type Tab = "open" | "queued" | "resolved";

// ---------------------------------------------------------------------------
// Search and the navigator (contracts §6)

export type ItemKind = "page" | "entry" | "global" | "claim" | "asset";

export interface IndexItem {
  kind: ItemKind;
  /** A path for a page; an entry id (`pages/pricing`, `globals/footer`), a claim id or an asset id. */
  id: string;
  title: string;
  /** A second line: a collection, a claim's value, an asset's alt text. */
  detail?: string;
  /** The page that shows it, when one page does. */
  path?: string;
  /** A page behind Outboard's sign-in, from outboard.json's `ui.content.gated`. */
  gated?: true;
}

export interface ContentIndex {
  pages: IndexItem[];
  /** Null on a site without a corpus. */
  corpus: null | { collections: { name: string; label: string; count: number }[]; items: IndexItem[] };
  /** How people arranged the Content panel; absent from an index built for search. */
  structure?: Structure;
}

export interface SearchHit extends IndexItem {
  snippet: string;
  /** The match's range inside the snippet. */
  match: [number, number];
  /** Occurrences on this item. */
  count: number;
}

/** How a field is edited: from the collection's declared type, or
 *  guessed from the value when it declares none. */
/** `image`: a picture by its address on the site (`/og/home.png`), previewed and replaced by upload. */
export type FieldKind = "text" | "number" | "boolean" | "date" | "choice" | "list" | "entry" | "asset" | "claim" | "image";

/** What one item of a `list` field is: free text, a value from `options`, or a reference. */
export type ListItemKind = "text" | "choice" | "number" | "date" | "entry" | "asset" | "claim";

/** A collection's field declaration, as `collection.json` (Outboard Data) or
 *  outboard.json's `collections` gives it: a type, and what qualifies it. */
export interface FieldSpecLike {
  type: "string" | "number" | "boolean" | "date" | "list" | "object" | "claim" | "asset" | "entry";
  required?: boolean;
  label?: string;
  description?: string;
  /** A list's items: `string` when left out. */
  of?: "string" | "number" | "boolean" | "date" | "claim" | "asset" | "entry";
  /** The values a string, or a list of strings, may take. */
  options?: string[];
  /** The collection an entry reference names its entries from. */
  collection?: string;
}

/** One field of an entry as the fallback editor shows it: a key path, a
 *  label, its text, and whether it is plain enough to edit as text. */
export interface EntryField {
  path: string;
  label: string;
  /** The value as text (a number as written, `true`/`false`, a date
   *  `YYYY-MM-DD`); a list's items joined with ", ", for reading. */
  value: string;
  editable: boolean;
  /** Prose: shown as a multi-line field. */
  long?: boolean;
  /** How it edits; plain text when absent. */
  kind?: FieldKind;
  /** A list's items; what a save of a list sends. */
  items?: string[];
  /** What a list's items are. */
  of?: ListItemKind;
  /** The values a choice, or a list of choices, may take. */
  options?: string[];
  /** An entry reference's collection: what its picker lists. */
  collection?: string;
  /** How a reference names its entry: by entry id (`posts/hello`, a corpus) or by the slug alone (`hello`, a site's own Markdown). */
  refs?: "id" | "slug";
  required?: boolean;
  /** The declaration's description, under the field. */
  description?: string;
  /** Declared, but the entry doesn't have it yet: saved only once it has a value. */
  missing?: true;
  /** For a list of words: what the collection's other entries hold, most used first. */
  suggest?: string[];
  /** A heading the editor shows above the first field of each group. */
  group?: string;
}

/** An entry as the fallback editor edits it (contracts §6). A page is a
 *  document — title, description, a Markdown body — derived from its blocks
 *  and reconciled back to them with their ids kept. */
export type EntryDoc =
  | {
      kind: "page";
      title: string;
      description: string;
      body: string;
      unsupported: string[];
      /** Its settings: the path it's at (`meta.canonicalUrl`), the
       *  title search and previews show (empty: `title`), and the asset its
       *  link previews show (empty: the site's). */
      path?: string;
      seoTitle?: string;
      image?: string;
    }
  | { kind: "markdown"; fields: EntryField[]; body: string }
  | { kind: "json"; fields: EntryField[] }
  | { kind: "claim"; statement: string; value: string }
  /** `file` and the size are the asset's record, shown beside it; a
   *  replacement goes through its own route, not a save. */
  | { kind: "asset"; alt: string; url: string | null; file?: string; width?: number; height?: number; uses?: number };

export interface EntryView {
  /** The index id: an entry or global id, a claim id or an asset id. */
  id: string;
  itemKind: ItemKind;
  title: string;
  /** Corpus-relative file it lives in. */
  file: string;
  /** The page that shows it, when one does. */
  path?: string;
  /** Changes whenever the file does; a save names the version it edited. */
  version: string;
  doc: EntryDoc;
  /** Why it can't be edited here, when it can't. */
  readOnly?: string;
  /** After a save of a page's settings: what Outboard couldn't write itself, as words for an agent. */
  ask?: string;
}

// ---------------------------------------------------------------------------
// Releases (contracts §7): a release's changes in plain language, and the
// content check a publish passes.

export interface DiffItem {
  /** What changed, for a person: "Hero section · Subtitle". */
  label: string;
  change: "added" | "removed" | "changed";
  before?: string;
  after?: string;
  /** Where in a JSON entry the change sits, opaque to the overlay:
   *  a change that has one can be discarded on its own, the rest of the
   *  entry kept. Changes that share one go together. */
  part?: string;
}

export interface ContentChange {
  file: string;
  /** The entry id the site's fields name (`pages/pricing`), when it is one. */
  entry: string | null;
  /** "Pricing", "Claims", "Footer". */
  title: string;
  kind: "page" | "entry" | "claims" | "assets" | "global" | "other";
  status: "added" | "modified" | "deleted";
  /** A page that shows it, to preview. */
  path?: string;
  items: DiffItem[];
  /** Threads (#n) whose commits touched it. */
  threads: number[];
  /** Who changed it: names from the commits. */
  by: string[];
}

export interface CodeChange {
  file: string;
  /** What a person would call it: "Careers", "SiteNav", "Styles", an entry's title. */
  label: string;
  /** What kind of thing it is, where the name doesn't say: "Component", "Setup". */
  note?: string;
  /** What it is to a reviewer: a page, an entry of the site's own content, a picture
   *  or other file the site serves, its styles (stylesheets, fonts), a component or layout, or code. */
  group: "page" | "content" | "media" | "style" | "component" | "code";
  /** A content entry's collection, by its folder: "archive". */
  collection?: string;
  /** A picture's size, and where the site serves it when it does. */
  bytes?: number;
  url?: string;
  status: "added" | "modified" | "deleted";
  added: number;
  removed: number;
  path?: string;
  /** The commits' subjects, newest last. */
  subjects: string[];
  threads: number[];
  by: string[];
}

export interface ReleaseChanges {
  release: Release;
  /** The branch it publishes into. */
  base: string;
  content: ContentChange[];
  code: CodeChange[];
  /** Commits on the release, oldest first (subjects and authors only). */
  commits: { subject: string; by: string; at: string; threads: number[] }[];
}

/** One finding of the corpus validator, as the release view shows it. */
export interface CheckProblem {
  severity: "error" | "warning";
  rule: string;
  file: string;
  path?: string;
  message: string;
}

export interface CorpusCheck {
  errors: number;
  warnings: number;
  /** Errors first, at most 20. */
  problems: CheckProblem[];
}

/** A branch as the site's host built it (contracts §7): the
 *  address of its newest finished build, and whether that build has the
 *  branch's newest commit yet. */
export interface Preview {
  /** Where the newest finished build answers; null when none has finished. */
  url: string | null;
  /** Where Outboard itself reads that build, when `url` is an address on
   *  the site's own domain that only passes people on to it. */
  reads?: string;
  /** True when `url` shows the branch's head commit. */
  current: boolean;
  /** The head commit's build: finished, under way, failed, or not reported. */
  state: "ready" | "building" | "failed" | "none";
}

/** One commit as the site's host built it: what a publish waits
 *  for between its merge and the live site showing it. */
export interface CommitBuild {
  state: "ready" | "building" | "failed";
  /** When the host started it (ISO); null when it doesn't say. */
  startedAt: string | null;
  /** While it builds: how long the branch's last finished build took. */
  typicalMs?: number;
}

/** Where a publish is on its way to the live site (`GET /outboard/api/published`). */
export interface PublishedBuild {
  /** `live`: the live site serves the commit or a newer one; `built`: its build
   *  finished and the live site doesn't serve it yet; `waiting`: the host
   *  hasn't reported a build of it yet. */
  state: "live" | "built" | "building" | "waiting" | "failed";
  startedAt?: string | null;
  typicalMs?: number;
}

/** A step a publish reports as it goes, streamed as a line of JSON each. */
export type PublishStep = "check" | "save" | "merge" | "switch";

/** The release's content changes since a build (`GET /outboard/api/live`). */
export interface LiveEntry {
  id: string;
  /** As the build shows it; null when it is new since. */
  before: EntryDoc | null;
  /** As the release holds it; null when it is gone. */
  after: EntryDoc | null;
  /** It changed where `before` and `after` can't show it (an attribute, a binding): only its build shows it. */
  build?: true;
}

export interface LiveChanges {
  /** The release's head (or its corpus's version) these are of: the next poll's ETag. */
  version: string | null;
  entries: LiveEntry[];
  /** Files outside the corpus changed too (code, styles): only a build shows those. */
  code: boolean;
}

// -- skills ----------------------------------------------------------

export interface Skill {
  /** Its folder's name, and the `name` in its frontmatter. */
  id: string;
  /** Repo-relative path of its SKILL.md. */
  path: string;
  /** When to use it: what an agent reads before deciding to open it. */
  description: string;
  /** The instructions, below the frontmatter. */
  body: string;
}

export interface Instructions {
  /** Repo-relative: the file there is, or AGENTS.md, which a first save makes. */
  path: string;
  text: string;
  exists: boolean;
}

/** GET /api/skills: the instructions, and each skill with the name Settings shows. */
export interface SkillsView {
  instructions: Instructions;
  skills: (Skill & { title: string })[];
}

export interface SkillSet {
  instructions: Instructions;
  skills: Skill[];
}
