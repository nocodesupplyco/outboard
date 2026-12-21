// @nocodesupplyco/outboard/server — the framework-free core (contracts §3).
// `createOutboard(options).handle(request)` answers every Outboard route under
// the base path and returns null for anything else, so a host falls through
// to its own pages. Web-standard Request/Response only.

import { deleteSkill, editInstructions, editSkill, readSkills, SKILL_DIRS, skillTitle, type SkillEdit, type SkillSet } from "./skills.js";
import { isAbsolute, relative, resolve } from "node:path";
import { BodyTooLarge, requestBytes, requestText } from "./body.js";
import { AGENT_TOKEN_TTL_MS, base64url, cookie, HANDOFF_TTL_MS, type AgentPayload, INVITE_TTL_MS, ON_COOKIE, parseCookies, PERSON_TOKEN_TTL_MS, resolveSecret, safeNext, timingSafeEqual, SESSION_COOKIE, SESSION_TTL_MS, LINK_TTL_MS, Signer } from "./auth.js";
import { assertionId, CHALLENGE_COOKIE, CHALLENGE_TTL_MS, creationOptions, newChallenge, requestOptions, userHandle, verifyAssertion, verifyRegistration } from "./passkey.js";
import { assetVersion, outboardFile, IMMUTABLE, readAsset, servedLoader } from "./assets.js";
import { playwrightCapturer, type Capturer, type InspectRequest } from "./capture.js";
import { gated, PASS_COOKIE, PASS_TTL_MS, previewGate } from "./gate.js";
import { THEME_NAME } from "./theme.js";
import { agentHandles, MAX_USER_NAME, normalizeMuted, normalizeTag, normalizeThemeSettings, promptFor, publicUser, roleOf, toJsonBytes } from "./config.js";
import { escapeHtml, mailerFromEnv, type Mailer } from "./mail.js";
import { agentToolset, connectCommand, handleMcp } from "./mcp.js";
import { personToolset } from "./mcp-person.js";
import { handleOAuth, resourceMetadataUrl, wellKnownSub } from "./oauth.js";
import { PresenceBoard } from "./presence.js";
import { deriveNotifications } from "./notifications.js";
import { attachmentNames, FILE_NAME, fileLabel, fileType, MAX_FILE_BYTES, MAX_FILES_BYTES } from "./attachments.js";
import { decodeDataUrl, decodeUploads, ImageError, screenshotName, sniffPicture } from "./screenshots.js";
import { decideReview, ReviewError, reviewMessages } from "./review.js";
import { agentAuthor, OutboardService, GENERAL_BRANCH, HttpError, userAuthor, type ReleasePage, type Settings } from "./service.js";
import { checkOp, type StructureOp } from "./structure.js";
import { signInPage } from "./signin.js";
import { gitStore, gitToplevel, StoreChangedError, StoreConflictError, type RepoStore, type StoreChange } from "./store.js";
import { defaultBackgroundTagger, keywordTagger, tagRequestFor, type Tagger } from "./tagging.js";
import { defaultRewriter, MAX_REWRITE_ASK, MAX_REWRITE_TEXT, type RewriteKind, type Rewriter } from "./rewrites.js";
import { defaultSummarizer, releaseDigest, type Summarizer } from "./summary.js";
import { defaultFollower, followerOf, followRequest, keywordFollower, queueFollow, type Follower } from "./follow.js";
import { dueSlot } from "./schedule.js";
import { dueInThread, handoffTo, mayBeDue, type TaskEvent } from "./triggers.js";
import { addAgentTags, addReply, agentReply, agentStart, agentStop, defaultAgent, commitMessages, qaAsk, type QaAsk, passReply, conversationOf, createThread, deleteComment, editComment, isChat, isScope, nextCommentId, parseMentions, parseThreadId, setResolved, setTags, threadAuthor } from "./threads.js";
import { NOTIFICATION_KINDS, type AgentConfig, type Anchor, type Comment, type CommentRef, type ContentIndex, type EntryField, type EntryView, type SiteCollectionConfig, type OutboardConfig, type SiteLogo, type NotificationKind, type PublishedBuild, type PublishStep, type Release, type TaskConfig, type Thread, type ThreadMeta, type User } from "./types.js";
import { buildIndex, Corpus, resolveCorpusRoot, searchContent, titleOf } from "./content.js";
import { type CorpusFiles, type OutboardData } from "@nocodesupplyco/outboard-data";
import { SiteCollections } from "./collections.js";
import { addAsset, applyEdit, SAVED_SINCE, applyField, applyFieldRuns, applyFields, fieldValues, applyMove, entryOrders, entryView, replaceAsset, versionOf } from "./entries.js";
import { pagesCiting } from "./claims.js";
import { liveChanges } from "./live.js";
import { findText, textElements, parseSource, replaceText } from "./markup.js";
import { blankPage, cleanPagePath, SiteIndex, type SitePage } from "./site.js";
import { releaseChanges } from "./changes.js";
import { checkCorpus, type CorpusCheck } from "./check.js";
import { checkFormatting, type FormattingFinding, formattingWords, reconcileFormatting } from "./formatting.js";
import { qaPage, qaReportWords, type QaReport, type SpellChecker } from "./qa.js";
import { AgentRunner, pictureAfter, runConversation, runtimeOf, STALE_RUN_MS, servedCommit, writerModel, type AgentDeps, type AgentModel, type Conversation } from "./agent.js";
import { askOf, fromSlack, isAsk, optionsText, releaseFooter, releaseName, SlackApi, slackFromEnv, toMrkdwn, verifySlack, type SlackAsk, type SlackConfig } from "./slack.js";
import { applyPick, pickFirst, quickFirst, QUICK_TIMEOUT_MS, requestOf, type Picked, type QuickDeps } from "./quick.js";
import { choices, needs, quickModel } from "@nocodesupplyco/outboard-models";
import { writerMissing } from "@nocodesupplyco/outboard-models/writer";
import { elsewhere, originOf, pagesOf } from "./preview.js";
import { deployBranch, deployCommit, derivedSecret, githubStoreFromEnv, hostRepo, liveUrl, setupCode, tokenLink } from "./hosted.js";
import { GithubRateLimitError, type ObjectKeep } from "./github.js";
import { forward, forwardedFrom, forwardTarget, releaseAddresses, trustedOrigin } from "./forward.js";
import { joinOrStart, waitAtMost } from "./store.js";
import { cleanProblems } from "./problems.js";
import { keptPath, ownPath } from "./own.js";
import { askText, fileLabels, htmlFilesOf, isRouteOf, pageOfId, PageSettings, type PageSettingsContext, settingsName, splitPageFields, withPageFields } from "./page-settings.js";

export * from "./types.js";
export * from "./threads.js";
export * from "./notifications.js";
export * from "./review.js";
export { PresenceBoard, PRESENCE_TTL_MS, type Present, type PresenceAt, type PresenceBeat, type PresenceState } from "./presence.js";
export { gitStore, memoryStore, StoreConflictError, DirtyTreeError, gitToplevel, type RepoStore, type MemoryStore, type StoreChange, type StoreAuthor, type GitStoreOptions } from "./store.js";
export { githubStore, GithubApiError, GithubRateLimitError, type GithubStoreOptions, type GithubStore, type ObjectKeep, type GithubAppAuth } from "./github.js";
export { githubStoreFromEnv, deployBranch, deployCommit, hostWaitUntil } from "./hosted.js";
export { previewAlias, previewAddress, releaseAddresses, type ReleaseAddresses } from "./preview.js";
export { Signer, resolveSecret, ensureGitignored, safeNext, type AgentPayload, type PersonPayload, type SessionPayload, type LinkPayload } from "./auth.js";
export { resendMailer, mailerFromEnv, type Mailer, type MagicLinkMail } from "./mail.js";
export type { Passkey } from "./types.js";
export { keywordTagger, writerTagger, parseTagReply, type Tagger, type TagRequest } from "./tagging.js";
export { keywordFollower, writerFollower, type Follower, type FollowRequest } from "./follow.js";
export { playwrightCapturer, findChromium, CaptureUnavailable, type Capturer, type CaptureRequest, type InspectRequest, type Inspection } from "./capture.js";
export { OutboardService, HttpError, pagePathOf, slugify, type ReleasePage } from "./service.js";
export { releaseChanges, threadRefs, codeLabel, entryIdOf, type ReleaseChanges, type ContentChange, type CodeChange, type DiffItem } from "./changes.js";
export { checkCorpus, type CorpusCheck } from "./check.js";
export * from "./formatting.js";
export { AgentRunner, runAgent, runtimeOf, writerModel, type AgentModel, type AgentDeps } from "./agent.js";
export { qaPage, writerSpellChecker, parseSpelling, type QaFinding, type QaResult, type SpellChecker } from "./qa.js";
export { roleOf, DEFAULT_ROLES } from "./config.js";
export { connectCommand, PROTOCOL_VERSIONS, TOOLS, WORK_QUEUE_PROMPT } from "./mcp.js";
export { PERSON_TOOLS } from "./mcp-person.js";
export { defaultConfig, normalizeConfig, normalizeUsers, normalizeTag, DEFAULT_TAGS } from "./config.js";

export interface OutboardOptions {
  /** The repository root. Default: the git toplevel of the working directory. */
  repoRoot?: string;
  /** Outboard's directory: absolute, or relative to `repoRoot`. Default `OUTBOARD_ROOT`
   *  (relative to the working directory), else `<repoRoot>/outboard`. */
  root?: string;
  /** Where Outboard answers. Default `/outboard`. */
  basePath?: string;
  /** The site's public URL: where agents' page paths resolve and, for a
   *  request that is not local, where sign-in links point. Default: outboard.json's `site.url`. */
  siteUrl?: string;
  /** A developer's own machine: the Astro integration sets it under
   *  `astro dev`, Next's route handlers under `next dev`, and `outboard
   *  serve` when it listens on loopback. Only then is a request local — from
   *  a loopback client, with nothing a proxy adds — and gets its sign-in link
   *  on the page, at the address it asked at. Default false: links point at
   *  `site.url` (or the live Outboard's address) and are never logged. */
  dev?: boolean;
  /** Default: the GitHub store when `OUTBOARD_GITHUB_REPO` is set, else local git at `repoRoot`. */
  store?: RepoStore;
  /** Optional email for sign-in links: anything with `sendMagicLink`
   *  (Resend's adapter is built in — `resendMailer`). Default: Resend when
   *  RESEND_API_KEY + OUTBOARD_MAIL_FROM are set; else none, and people sign in
   *  with a passkey or a link an admin copies (a local request still gets the
   *  link on the page). Null forces none. */
  mailer?: Mailer | null;
  /** Single sign-on: who a request is, from something the site
   *  already trusts — an OAuth or SSO proxy in front of it (Cloudflare
   *  Access, oauth2-proxy), or the site's own sign-in. Return their email
   *  (they must be in users.json, whose role still decides what they may do)
   *  or null; Outboard's own session is asked first. Trust only what your proxy
   *  sets and strips from what a browser sends. */
  identity?: (req: Request) => Promise<string | null> | string | null;
  /** Offer single sign-on on the sign-in page: a button to `<base>/sso`,
   *  the one address the proxy has to stand in front of. There `identity`
   *  is asked, and the person it names gets a session of Outboard's own, which
   *  then works everywhere a proxy isn't: the site's pages, a release's
   *  preview. Needs `identity`. A Worker's is `cloudflareOptions()`'s.
   *  A string names the provider on the button: `"Google"` reads
   *  "Continue with Google"; `true` reads "Continue with single sign-on". */
  sso?: boolean | string;
  /** Default: OUTBOARD_SECRET, else generated into `<repoRoot>/.outboard/secret`. */
  secret?: string;
  /** The background auto-tagger. Default: the writer when it is set up, else none
   *  (a keyword tagger then runs inline). Null turns the background tagger off. */
  tagger?: Tagger | null;
  /** Edit mode's suggested rewrites. Default: the writer's quick model
   *  when the writer is set up; null turns suggestions off. */
  rewriter?: Rewriter | null;
  /** Writes a release's summary in the release view. Default: the writer when it is set up, else none. */
  summarizer?: Summarizer | null;
  /** Whether a reply that names no agent still asks the thread's agent for
   *  something. Default: the writer when it is set up, else none (a
   *  keyword rule then runs inline). */
  follower?: Follower | null;
  /** Default: Playwright when installed. */
  capturer?: Capturer;
  /** Where this server itself can be reached from here, when it serves the
   *  site (the node adapter sets it): agents' captures of a path go there. */
  localUrl?: string;
  /** A site without a corpus: the repo-relative folder its HTML pages are
   *  files in (the node adapter sets it from `dir`), so Edit mode can find a
   *  page's file from its path. Default: the repository's root. */
  /** The site's own code in outboard/mods/, built: asked on each session read in
   *  dev and `serve`, where it rebuilds after a change. The integrations set it. */
  siteMods?: () => Promise<{ bytes: Uint8Array; version: string } | null>;
  /** Its version when a site build emitted it as a static file beside the overlay (`<base>/mods.js`). */
  siteModsVersion?: string;
  pagesDir?: string;
  /** `owner/repo`, when the build found it and nothing names it
   *  (`OUTBOARD_GITHUB_REPO`, the host): used only where a GitHub token or
   *  app is set. The Astro integration fills it on a Workers build. */
  githubRepo?: string;
  /** What the first person proves they set the deployment up with, while
   *  users.json is empty. Default: the GitHub token of a deployment that
   *  keeps everything in GitHub; null where nobody may claim the site. */
  setupCode?: string | null;
  /** The branch general feedback lives on. */
  defaultBranch?: string;
  /** The branch this deployment was built from (a hosted store's
   *  `currentBranch`): the Astro integration bakes in the build's. */
  deployBranch?: string;
  /** The commit this deployment was built from, answered at `GET /api/build`:
   *  the Astro integration bakes in the build's. */
  deployCommit?: string;
  /** How this deployment shows its branch's content: `build`, as it
   *  was built (the default), or `on-request`, its pages rendered from the
   *  branch's corpus as it is now — a draft's preview that needs no build
   *  for a change of words. The Astro integration sets it on such a build;
   *  `GET /api/build` says so (`onRequest`). */
  drafts?: "build" | "on-request";
  /** The Outboard Data corpus the site reads, absolute or relative to `repoRoot`.
   *  Default OUTBOARD_CORPUS_ROOT, else `<repoRoot>/outboard/content` when it holds a
   *  corpus.config.json. Without one, search and the navigator list pages only. */
  corpus?: string;
  /** How Outboard reads the site's own pages for search, and forwards to the
   *  live Outboard (default: global fetch). */
  siteFetch?: typeof fetch;
  /** The host's own cache for the repository's unchanging objects, which
   *  the GitHub store set up from the environment asks before GitHub.
   *  A Worker's is `cloudflareOptions()`'s. */
  objects?: ObjectKeep;
  /** The live Outboard every deployment of the site uses. A deployment
   *  at another address — a release's preview — answers only its loader and
   *  `GET /api/build` and forwards everything else there. Default
   *  `OUTBOARD_URL`; unset, every deployment is its own Outboard. */
  outboardUrl?: string;
  /** QA's spelling and grammar check. Default: the writer when it is set up; null turns it off. */
  spell?: SpellChecker | null;
  /** QA follows links to other sites (default true). */
  qaExternal?: boolean;
  /** The built-in agent's model (contracts §7). Default: the writer when it
   *  is set up; null turns the built-in agent off. */
  agentModel?: AgentModel | null;
  /** How long the built-in agent waits for a hosted draft's preview to build its newest change before reading its pages. Default 4 minutes. */
  previewWaitMs?: number;
  /** How often that wait asks the host. Default 10 seconds. */
  previewPollMs?: number;
  /** Where the built-in agent's runs go. Default: this process, in
   *  the background. A host that stops a request's work soon after it
   *  answers (a Cloudflare Worker) sends each to a queue, whose consumer
   *  calls `outboard.work(thread)`. */
  agentDispatch?: (job: AgentJob) => Promise<unknown>;
  /** The site's Slack app: a mention of it in Slack asks an agent,
   *  as the person who asked. Default: SLACK_BOT_TOKEN + SLACK_SIGNING_SECRET
   *  when both are set; null turns it off. */
  slack?: SlackConfig | null;
}

/** A run of the built-in agent, handed to `agentDispatch`: the thread, and
 *  the site's origin as the request that asked for it saw it — a queue's
 *  consumer may start where no request has been. */
export interface AgentJob {
  /** The thread to work; absent for a Slack ask. */
  thread?: string;
  /** A mention of the site's Slack app to answer, in place of a thread. */
  slack?: SlackAsk;
  origin?: string;
  /** When the job was sent, in ms since the epoch: the run's timing tells the queue's part. */
  sent?: number;
  /** Not a run: the after picture of a quick change, for this reply of the agent's. */
  picture?: string;
}

export interface HandleContext {
  /** The client's address, when the host knows it (Astro's `clientAddress`, node's socket). */
  clientAddress?: string;
  /** Keeps work going after the response, on a host that stops a request's
   *  work once it has answered (a Cloudflare Worker, a Vercel function):
   *  the built-in agent, auto-tagging. `hostWaitUntil()` finds the host's. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface Outboard {
  handle(req: Request, ctx?: HandleContext): Promise<Response | null>;
  /** Resolves when background work (auto-tagging) has settled. */
  idle(): Promise<void>;
  /** The base path, normalised. */
  readonly basePath: string;
  /** Mint an agent token (for a CLI or an admin UI). */
  agentToken(agent: string, scope?: string): Promise<string>;
  /** A sign-in link for someone in users.json, good for seven days or until
   *  they save a passkey: `outboard link`, for the first admin. */
  signInLink(email: string, origin: string): Promise<string>;
  /** The service, once ready. */
  service(): Promise<OutboardService>;
  /** On a deployment that renders its branch's content on request:
   *  the corpus's files as the branch holds them now, with that commit.
   *  Null with no deployment branch or no corpus in the store. */
  draftCorpus(): Promise<{ files: CorpusFiles; commit: string } | null>;
  /** Run the built-in agent on a thread now, here, if it is still waiting
   *  for it (or a run on it stopped half done): what a queue's consumer
   *  calls with a dispatched job. */
  work(thread: string, origin?: string, sent?: number, picture?: string): Promise<void>;
  /** Answer a mention of the site's Slack app: what a queue's
   *  consumer calls with a dispatched job's `slack`. */
  slack(ask: unknown, origin?: string): Promise<void>;
  /** Post every scheduled task that's due to General updates, and
   *  queue its agent: what a Worker's cron, the node server's timer or
   *  `POST /outboard/api/tasks/tick` calls. Resolves with the threads it opened. */
  tick(ctx?: HandleContext): Promise<string[]>;
  /** Who is signed in to Outboard on this request, by its session cookie, with
   *  what their role allows; null for anyone else. For a site's own
   *  pages and routes, to show or refuse them by Outboard's sign-in and roles:
   *  it only reads, and grants nothing Outboard's own routes don't check. */
  whoIs(req: Request): Promise<Person | null>;
  /** Where to send someone to sign in, and back to `next` after (a path on this site). */
  signInPath(next?: string): string;
  /** A release preview's lock: on a deployment of a release's branch
   *  (`outboard/…`) that forwards to the live Outboard, null when this request may
   *  go on to the site's own pages, else the answer to give instead (sign in
   *  for a page, 401 for anything else). Null everywhere else. The Worker,
   *  the node server and the Astro integration call it before the site. */
  gate(req: Request): Promise<Response | null>;
  /** What one of the site's own Settings pages saved, for the site's
   *  own pages and routes: outboard.json's `siteSettings.<id>`; undefined when
   *  nothing is saved. Committed to the repository, so never a key. */
  siteSetting(id: string): Promise<unknown>;
}

/** Someone signed in to Outboard, as a site's own code sees them. */
export interface Person {
  handle: string;
  name: string;
  email: string;
  /** Their role's name in outboard.json (`admin`, `editor`, `commenter` or the site's own). */
  role: string;
  /** What that role allows: change content, publish, manage Outboard. */
  can: { edit: boolean; publish: boolean; manage: boolean };
}

/** The most the session waits on general updates' draft log. */
const DRAFT_SINCE_MS = 1500;
const RELEASE_COOKIE = "outboard_release";
/** How often a signed-in request may tick the schedules, on a host whose cron doesn't. */
const TICK_EVERY_MS = 5 * 60_000;

/** The cookie that keeps a person's own release on a hosted store. */
/** The sign-in page's site look: the logo, and the title of the gated page signing in leads to. */
function signInLook(config: OutboardConfig, next: string): { logo?: SiteLogo; going: string | null } {
  const path = next.split(/[?#]/)[0]!.replace(/(.)\/+$/, "$1");
  const going = config.ui?.content?.gated?.find((g) => g.path === path)?.title ?? null;
  return { ...(config.site.logo ? { logo: config.site.logo } : {}), going };
}

function releaseCookieFor(url: URL, scope: string): string {
  return `${RELEASE_COOKIE}=${scope}; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${url.protocol === "https:" ? "; Secure" : ""}`;
}
const MAX_JSON_BYTES = 3 * 1024 * 1024;
/** A comment with files: its files' base64, its screenshot and its words. */
const MAX_COMMENT_BYTES = Math.ceil(MAX_FILES_BYTES * 1.37) + MAX_JSON_BYTES;

// Nothing Outboard answers belongs in a search engine.
const SECURITY_HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Robots-Tag": "noindex" };

/** Issued to them before their `tokensFrom`: refused. */
function revoked(user: User, iat: number): boolean {
  return !!user.tokensFrom && Date.parse(user.tokensFrom) > iat;
}

/** An agent's key still works: within its 90 days (a key minted
 *  before keys carried `exp` counts them from `iat`), and minted after its
 *  agent's `tokensFrom`. */
function agentKeyLive(agent: AgentConfig, key: AgentPayload, now = Date.now()): boolean {
  if ((key.exp ?? key.iat + AGENT_TOKEN_TTL_MS) <= now) return false;
  return !agent.tokensFrom || Date.parse(agent.tokensFrom) <= key.iat;
}

/** A copied sign-in link still works: not revoked, and no passkey
 *  saved since it was made — saving one is what it was for. */
function inviteLive(user: User, iat: number): boolean {
  return !revoked(user, iat) && !(user.passkeys ?? []).some((p) => Date.parse(p.added) >= iat);
}

/** Someone's passkeys as they see them: never the keys. */
function passkeyList(user: User): { id: string; name: string; added: string }[] {
  return (user.passkeys ?? []).map((p) => ({ id: p.id, name: p.name, added: p.added }));
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...headers } });
}
function fail(status: number, error: string): Response {
  return json({ error }, status);
}

const FORWARDED_HEADERS = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip", "cf-connecting-ip"];

function isLoopbackAddress(addr: string): boolean {
  const a = addr.replace(/^::ffff:/, "");
  return a === "127.0.0.1" || a.startsWith("127.") || a === "::1" || a === "localhost";
}

/** A request from this machine: only on a developer's machine (the adapter
 *  says so, `dev` — never guessed from the Host a request names), from
 *  a loopback client when the host knows it, and with nothing a proxy adds. A
 *  proxy on this machine makes every visitor look local, so a request it
 *  forwarded never is. */
export function isLocalRequest(req: Request, ctx: HandleContext | undefined, dev: boolean): boolean {
  if (!dev) return false;
  if (FORWARDED_HEADERS.some((h) => req.headers.has(h))) return false;
  // The address asked for is this machine's own name: a page on another name that
  // resolves here (DNS rebinding), or a proxy that keeps the public Host, is not local.
  let host = "";
  try {
    host = new URL(req.url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!(host === "localhost" || host.endsWith(".localhost") || isLoopbackAddress(host))) return false;
  // A browser says where a request came from: another site's page never counts.
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  return ctx?.clientAddress === undefined || isLoopbackAddress(ctx.clientAddress);
}

/** Whether a site's address is unset or this machine's own (localhost, a loopback address). */
export function localSite(address: string | undefined): boolean {
  if (!address) return true;
  try {
    const host = new URL(address).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host.endsWith(".localhost") || isLoopbackAddress(host);
  } catch {
    return false;
  }
}

/** A rate limit's log, forgetting anyone whose last try is past its window: it never grows without end. */
function prune(log: Map<string, number[]>, now: number, window: number): void {
  if (log.size < 1000) return;
  for (const [key, times] of log) if (now - (times.at(-1) ?? 0) >= window) log.delete(key);
}

function normaliseBase(base: string | undefined): string {
  const b = `/${(base ?? "/outboard").replace(/^\/+|\/+$/g, "")}`;
  return b === "/" ? "" : b;
}

/** A page's HTML when the site answers 200 with HTML, else null. */
async function fetchHtml(fetcher: typeof fetch, url: string): Promise<string | null> {
  try {
    const res = await fetcher(url, { headers: { Accept: "text/html", "X-Outboard-Crawl": "1" }, redirect: "follow", signal: AbortSignal.timeout(8000) });
    if (!res.ok || !/html/i.test(res.headers.get("content-type") ?? "")) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function readBody(req: Request, max = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const text = await requestText(req, max);
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "The request body is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new HttpError(400, "The request body must be a JSON object.");
  return parsed as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Input sanitising: keep the fields the contract names, with their types.
// ---------------------------------------------------------------------------

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const clamp01 = (v: unknown): number => Math.min(1, Math.max(0, num(v) ?? 0.5));

function cleanPage(raw: unknown): Thread["page"] {
  if (typeof raw !== "object" || raw === null) throw new HttpError(400, "`page` is required: { path, title? }.");
  const r = raw as Record<string, unknown>;
  const path = str(r.path, 2048);
  if (!path || !path.startsWith("/")) throw new HttpError(400, "`page.path` must be a path starting with /.");
  const title = str(r.title, 300);
  return { path, ...(title ? { title } : {}) };
}

/** What a reply points at on a page: a page and an anchor, cleaned as a comment's are; absent is null. */
function cleanRef(raw: unknown): CommentRef | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new HttpError(400, "`ref` must be { page, anchor } or null.");
  const r = raw as Record<string, unknown>;
  const anchor = cleanAnchor(r.anchor);
  if (!anchor) throw new HttpError(400, "`ref.anchor` is required.");
  return { page: cleanPage(r.page), anchor };
}

/** A drawing's limits: strokes, and numbers in one stroke. */
const INK_STROKES = 24;
const INK_NUMBERS = 400;

function cleanAnchor(raw: unknown): Anchor | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") throw new HttpError(400, "`anchor` must be an object or null.");
  const r = raw as Record<string, unknown>;
  const selector = str(r.selector, 2000);
  if (!selector) throw new HttpError(400, "`anchor.selector` is required.");
  const off = (typeof r.offset === "object" && r.offset !== null ? r.offset : {}) as Record<string, unknown>;
  const anchor: Anchor = { selector, offset: { x: clamp01(off.x), y: clamp01(off.y) } };
  const text = str(r.text, 500);
  if (text) anchor.text = text;
  if (typeof r.source === "object" && r.source !== null) {
    const s = r.source as Record<string, unknown>;
    const file = str(s.file, 1000);
    if (file) {
      anchor.source = { file };
      const line = num(s.line);
      const column = num(s.column);
      if (line !== undefined) anchor.source.line = Math.max(0, Math.floor(line));
      if (column !== undefined) anchor.source.column = Math.max(0, Math.floor(column));
    }
  }
  if (typeof r.field === "object" && r.field !== null) {
    const f = r.field as Record<string, unknown>;
    const entry = str(f.entry, 500);
    const path = str(f.path, 500);
    if (entry && path) anchor.field = { entry, path };
  }
  if (!anchor.field && typeof r.block === "object" && r.block !== null) {
    const b = r.block as Record<string, unknown>;
    const entry = str(b.entry, 500);
    const id = str(b.id, 500);
    if (entry && id) anchor.block = { entry, id };
  }
  const tag = str(r.tag, 40);
  if (tag) anchor.tag = tag.toLowerCase();
  if (Array.isArray(r.classes)) anchor.classes = r.classes.filter((c): c is string => typeof c === "string").slice(0, 30).map((c) => c.slice(0, 120));
  if (typeof r.quote === "object" && r.quote !== null) {
    const q = r.quote as Record<string, unknown>;
    const exact = str(q.exact, 1000)?.trim();
    if (exact) {
      anchor.quote = { exact };
      const prefix = str(q.prefix, 64);
      const suffix = str(q.suffix, 64);
      if (prefix) anchor.quote.prefix = prefix;
      if (suffix) anchor.quote.suffix = suffix;
    }
  }
  if (typeof r.area === "object" && r.area !== null) {
    const a = r.area as Record<string, unknown>;
    if ([a.x, a.y, a.w, a.h].some((v) => num(v) === undefined)) throw new HttpError(400, "`anchor.area` needs x, y, w and h, as fractions of the element's box.");
    const x = clamp01(a.x);
    const y = clamp01(a.y);
    const w = Math.min(clamp01(a.w), 1 - x);
    const h = Math.min(clamp01(a.h), 1 - y);
    if (w > 0 && h > 0) anchor.area = { x, y, w, h };
  }
  if (r.ink !== undefined && anchor.area) {
    if (!Array.isArray(r.ink) || r.ink.length > INK_STROKES) throw new HttpError(400, `\`anchor.ink\` is at most ${INK_STROKES} strokes.`);
    const strokes: number[][] = [];
    for (const raw of r.ink) {
      if (!Array.isArray(raw) || raw.length < 4 || raw.length % 2 || raw.length > INK_NUMBERS || raw.some((v) => num(v) === undefined)) throw new HttpError(400, `Each stroke in \`anchor.ink\` is x, y pairs (2 to ${INK_NUMBERS / 2} points), as fractions of the area.`);
      strokes.push(raw.map((v) => Math.round(clamp01(v) * 1000) / 1000));
    }
    if (strokes.length) anchor.ink = strokes;
  }
  return anchor;
}

/** `{ kind: "page" }` asks for a new page at `page.path`: a path that can be one, and no pin. */
function cleanRequest(raw: unknown, page: Thread["page"], anchor: Anchor | null): Thread["request"] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || (raw as Record<string, unknown>).kind !== "page") throw new HttpError(400, "`request` must be { kind: \"page\" }.");
  if (anchor) throw new HttpError(400, "A page request isn’t pinned to an element.");
  const path = cleanPagePath(page.path);
  if (!path || path !== page.path) throw new HttpError(400, "A new page needs a path like /careers: lowercase words joined by hyphens.");
  return { kind: "page" };
}

function cleanMeta(raw: unknown): ThreadMeta {
  if (typeof raw !== "object" || raw === null) return {};
  const r = raw as Record<string, unknown>;
  const meta: ThreadMeta = {};
  const url = str(r.url, 2048);
  if (url) meta.url = url;
  if (typeof r.viewport === "object" && r.viewport !== null) {
    const v = r.viewport as Record<string, unknown>;
    const width = num(v.width);
    const height = num(v.height);
    if (width !== undefined && height !== undefined) {
      meta.viewport = { width: Math.round(width), height: Math.round(height) };
      const dpr = num(v.dpr);
      if (dpr !== undefined) meta.viewport.dpr = dpr;
    }
  }
  if (typeof r.scroll === "object" && r.scroll !== null) {
    const s = r.scroll as Record<string, unknown>;
    meta.scroll = { x: Math.round(num(s.x) ?? 0), y: Math.round(num(s.y) ?? 0) };
  }
  const browser = str(r.browser, 200);
  if (browser) meta.browser = browser;
  if (r.colorScheme === "light" || r.colorScheme === "dark") meta.colorScheme = r.colorScheme;
  const problems = cleanProblems(r.problems);
  if (problems) meta.problems = problems;
  return meta;
}

/** `files`: a comment that carries files may have no words. */
function cleanBody(raw: unknown, files = false): string {
  const body = typeof raw === "string" ? raw.trim() : "";
  if (body === "" && !files) throw new HttpError(400, "Write a comment first.");
  if (body.length > 10_000) throw new HttpError(400, "The comment is longer than 10,000 characters.");
  return body;
}

function threadNumber(raw: string): number {
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) throw new HttpError(404, "Not found.");
  return Number(raw);
}

function scopeParam(raw: string): string {
  if (!isScope(raw)) throw new HttpError(404, "Not found.");
  return raw;
}

// ---------------------------------------------------------------------------

export function createOutboard(options: OutboardOptions = {}): Outboard {
  const basePath = normaliseBase(options.basePath);
  const pending = new Set<Promise<unknown>>();
  const sendLog = new Map<string, number[]>();
  // Edit mode's suggested rewrites: one quick call each, a few a minute per person.
  const rewriter = options.rewriter === undefined ? defaultRewriter() : options.rewriter;
  const rewriteLog = new Map<string, number[]>();
  const summarizer = options.summarizer === undefined ? defaultSummarizer() : options.summarizer;
  const summaryLog = new Map<string, number[]>();
  const presence = new PresenceBoard();
  // Pages Outboard reads itself carry its pass through a release preview's lock:
  // a cookie good for ten minutes at the one origin it names, so
  // it opens nothing anywhere else. The live site ignores it.
  const passes = new Map<string, { token: string; until: number }>();
  const passCookie = async (target: string): Promise<{ name: string; value: string } | null> => {
    const origin = originOf(target);
    if (!origin) return null;
    let signer: Signer;
    try {
      signer = (await ready()).signer;
    } catch {
      return null;
    }
    const now = Date.now();
    let held = passes.get(origin);
    if (!held || held.until < now + 60_000) {
      held = { token: await signer.sign({ typ: "pass", aud: origin, exp: now + PASS_TTL_MS }), until: now + PASS_TTL_MS };
      if (passes.size > 50) passes.clear();
      passes.set(origin, held);
    }
    return { name: PASS_COOKIE, value: held.token };
  };
  const plainFetch = options.siteFetch ?? fetch;
  const passFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pass = await passCookie(target);
    if (!pass) return plainFetch(input as RequestInfo, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const had = headers.get("cookie");
    headers.set("cookie", `${had ? `${had}; ` : ""}${pass.name}=${pass.value}`);
    return plainFetch(input as RequestInfo, { ...init, headers });
  }) as typeof fetch;
  /** Whether this deployment says, plainly, that it has no such page: a 404. Anything else, a failure to ask included, is not "gone". */
  const gone = async (origin: string, path: string): Promise<boolean> => {
    const page = path.split(/[?#]/)[0]!;
    if (page === "/" || page === basePath || page.startsWith(`${basePath}/`)) return false;
    try {
      const res = await passFetch(`${origin}${page}`, { headers: { Accept: "text/html", "X-Outboard-Crawl": "1" }, redirect: "follow", signal: AbortSignal.timeout(4000) });
      await res.body?.cancel();
      return res.status === 404;
    } catch {
      return false;
    }
  };
  const withPass = (c: Capturer): Capturer => {
    const cookies = async (url: string) => {
      const pass = await passCookie(url);
      return pass ? [pass] : [];
    };
    return {
      capture: async (req) => c.capture({ ...req, cookies: [...(req.cookies ?? []), ...(await cookies(req.url))] }),
      ...(c.inspect ? { inspect: async (req: InspectRequest) => c.inspect!({ ...req, cookies: [...(req.cookies ?? []), ...(await cookies(req.url))] }) } : {}),
    };
  };
  const site = new SiteIndex({ basePath, fetch: passFetch });
  const pageSettings = new PageSettings();
  const outboardUrl = options.outboardUrl ?? liveUrl();
  const local = (req: Request, ctx: HandleContext | undefined) => isLocalRequest(req, ctx, options.dev === true);
  /** Where a sign-in link this request asks for points: the address it
   *  asked at on a developer's machine; else the site's own address, never the
   *  Host a request names, which a caller sets. Null with none to point at. */
  const linkOrigin = (req: Request, ctx: HandleContext | undefined, url: URL, siteUrl: string | undefined): string | null => (local(req, ctx) ? url.origin : ((siteUrl ? originOf(siteUrl) : null) ?? (outboardUrl ? originOf(outboardUrl) : null)));

  // The site's own folders of Markdown, kept between requests while outboard.json names the same ones.
  let ownKept: { key: string; value: SiteCollections } | null = null;
  const ownCollections = (list: SiteCollectionConfig[] | undefined): SiteCollections => {
    const key = JSON.stringify(list ?? []);
    if (ownKept?.key !== key) ownKept = { key, value: new SiteCollections(list ?? []) };
    return ownKept.value;
  };

  /** A deployment that knows its repository and has no token for it yet. */
  class NeedsToken extends Error {
    constructor(readonly repo: string) {
      super(`Outboard needs a GitHub token for ${repo}: set OUTBOARD_GITHUB_TOKEN on this deployment.`);
    }
  }

  interface Ready {
    service: OutboardService;
    signer: Signer;
    /** What the first person proves they set this deployment up with, or null where nobody can claim it. */
    setupCode: string | null;
    mailer: Mailer | null;
    tagger: Tagger | null;
    follower: Follower | null;
    capturer: Capturer;
    corpus: Corpus | null;
  }

  // Set up once; a request that joins another's setup waits a bounded time,
  // since a cancelled one on a Worker never finishes.
  let readyValue: Ready | null = null;
  let readyPromise: Promise<Ready> | null = null;
  const ready = async (): Promise<Ready> => {
    if (readyValue) return readyValue;
    return joinOrStart(readyPromise ?? undefined, () => {
      const p = setUp();
      readyPromise = p;
      p.then(
        (value) => void (readyValue ??= value),
        () => void (readyPromise === p && (readyPromise = null)),
      );
      return p;
    });
  };
  const setUp = (): Promise<Ready> =>
    (async () => {
      // A deployment without a checkout keeps everything in GitHub.
      let corpusPath: string | null = null;
      const envStore = options.store ? null : githubStoreFromEnv(process.env, { ...(options.githubRepo ? { repo: options.githubRepo } : {}), ...(options.defaultBranch ? { defaultBranch: options.defaultBranch } : {}), ...(options.deployBranch ? { branch: options.deployBranch } : {}), previewBuild: `${basePath}/api/build`, previewIgnore: [options.root ?? process.env.OUTBOARD_ROOT ?? "outboard"], previewContent: () => corpusPath, ...(options.objects ? { objects: options.objects } : {}) });
      // A deployment made from a deploy button has one secret, its way in to GitHub: it signs with a key made from that.
      const derived = !options.secret && !process.env.OUTBOARD_SECRET && envStore ? await derivedSecret() : null;
      const needRepo = (!options.store && !envStore) || (!options.secret && !process.env.OUTBOARD_SECRET && !derived);
      const repoRoot = options.repoRoot ? resolve(options.repoRoot) : needRepo ? await gitToplevel(process.cwd()).catch(() => null) : null;
      // A host built this from a repository, and Outboard has no way in to it yet (a site
      // made from a deploy button, before its token): the page says what is left to do.
      if (!options.store && !envStore && !repoRoot) {
        const built = hostRepo(process.env, options.githubRepo);
        if (built) throw new NeedsToken(built);
      }
      if (!options.store && !envStore && !repoRoot) throw new Error("Outboard stores everything in git: run it inside a git repository, pass `repoRoot`, or set OUTBOARD_GITHUB_REPO for a deployment.");
      const envRoot = process.env.OUTBOARD_ROOT;
      let rootRel: string;
      if (repoRoot) {
        const abs = options.root ? (isAbsolute(options.root) ? options.root : resolve(repoRoot, options.root)) : envRoot ? resolve(/* turbopackIgnore: true */ process.cwd(), envRoot) : resolve(repoRoot, "outboard");
        rootRel = relative(repoRoot, abs).split("\\").join("/");
        if (rootRel === "" || rootRel.startsWith("..") || isAbsolute(rootRel)) throw new Error(`The Outboard root ${abs} must be inside the repository ${repoRoot}.`);
      } else rootRel = (options.root ?? envRoot ?? "outboard").replace(/^\/+|\/+$/g, "");
      const store = options.store ?? envStore ?? gitStore({ repoRoot: repoRoot!, ...(options.defaultBranch ? { defaultBranch: options.defaultBranch } : {}) });
      const secret = await resolveSecret({ ...(options.secret ? { secret: options.secret } : derived ? { secret: derived } : {}), repoRoot });
      const service = new OutboardService({ store, root: rootRel, ...(options.siteUrl ? { site: { url: options.siteUrl } } : {}) });
      // A task's trigger hears of a thread through every write.
      service.onWritten = (thread) => {
        if (mayBeDue(thread)) background(() => followUp(service, thread.scope, thread.number), undefined);
      };
      return {
        service,
        signer: new Signer(secret),
        setupCode: options.setupCode !== undefined ? options.setupCode || null : envStore ? setupCode() : null,
        mailer: options.mailer === undefined ? mailerFromEnv() : options.mailer,
        tagger: options.tagger === undefined ? defaultBackgroundTagger() : options.tagger,
        follower: options.follower === undefined ? defaultFollower() : options.follower,
        capturer: withPass(options.capturer ?? playwrightCapturer()),
        corpus: await (async () => {
          const root = resolveCorpusRoot(options.corpus, repoRoot);
          // No checkout to look in: the corpus is a path in the repository, read through the store.
          const corpus = root && (repoRoot || store.switchTo) ? Corpus.at(root, repoRoot, rootRel) : store.switchTo ? null : await Corpus.inStore(store, options.corpus ?? process.env.OUTBOARD_CORPUS_ROOT, repoRoot, rootRel);
          corpusPath = corpus?.repoPath ?? null;
          return corpus;
        })(),
      };
    })();

  /** Every page in a scope's release, for the agents' release_pages:
   *  its diff's pages by path (the Pages panel's list also reads claims' pages), its comments, its hand-added pages. */
  const quickReleasePages = async (r: Ready, scope: string): Promise<ReleasePage[]> => {
    const svc = r.service;
    const release = await svc.readRelease(scope);
    const changed = new Map<string, ReleasePage["status"]>();
    if (release && !release.deleted && (scope !== "main" || (await svc.rendersOn("main")) !== null)) {
      const changes = await releaseChanges({ store: svc.store, release, base: await svc.baseOf(release), outboardRoot: svc.root, corpusPath: r.corpus?.repoPath ?? null, ...(options.pagesDir !== undefined ? { pagesDir: options.pagesDir } : {}), pageOf: () => undefined });
      for (const c of [...changes.content, ...changes.code]) if (c.path) changed.set(c.path, changed.get(c.path) === "added" || c.status === "added" ? "added" : c.status === "deleted" ? "deleted" : "modified");
    }
    return svc.pagesInRelease(scope, changed, basePath);
  };

  /** QA (contracts §7): one page, or every page a scope's release
   *  points at, checked as a visitor gets it, each finding filed as a
   *  comment from `agent` in that scope, never twice. The one function the
   *  QA sheet, a chat message asking for QA and an agent's run_qa all run.
   *  Throws HttpError(400) with plain words when there's nothing to check. */
  const runQa = async (r: Ready, settings: Settings, input: { scope: string; release: Release | null; target: "release" | { path: string }; agent: AgentConfig; origin: string }): Promise<QaReport> => {
    const svc = r.service;
    const { scope, release, agent } = input;
    let paths: string[] = [];
    if (input.target === "release") {
      if (!release || release.deleted || release.published) throw new HttpError(400, "No release is active, so there is no release to check. Check this page instead.");
      const changes = await releaseChanges({ store: svc.store, release, base: await svc.baseOf(release), outboardRoot: svc.root, corpusPath: r.corpus?.repoPath ?? null, ...(options.pagesDir !== undefined ? { pagesDir: options.pagesDir } : {}), pageOf: () => undefined });
      const set = new Set<string>();
      for (const c of [...changes.content, ...changes.code]) if (c.path) set.add(c.path);
      for (const t of (await svc.threads(scope)).threads) set.add(t.page.path);
      paths = [...set].filter((p) => !p.startsWith(`${basePath}/`) && p !== basePath).slice(0, 25);
      if (paths.length === 0) throw new HttpError(400, `Nothing in “${release.name}” points at a page yet. Check this page instead.`);
    } else {
      // Any page of the site, the home page too — never Outboard's own.
      const raw = input.target.path.split(/[?#]/)[0]!;
      const one = raw.startsWith("/") && !raw.startsWith("//") && raw.length <= 300 && raw !== basePath && !raw.startsWith(`${basePath}/`) ? raw : null;
      if (!one) throw new HttpError(400, "QA checks a page of this site; this isn’t one.");
      paths = [one];
    }
    const origin = input.origin.replace(/\/+$/, "");
    const checked: QaReport["checked"] = [];
    const skipped = new Set<string>();
    // A hosted release is checked on its preview build.
    const source = await pagesOf(svc.store, await svc.workBranch(scope), origin);
    if (source.note) skipped.add(source.note);
    let filed = 0;
    for (const path of paths) {
      const html = await fetchHtml(passFetch, `${source.origin}${path}`);
      if (html === null) {
        checked.push({ path, title: path, findings: 0, filed: 0 });
        skipped.add(`${path} didn’t answer with a page, so it wasn’t checked.`);
        continue;
      }
      const result = await qaPage({ path, html, origin: source.origin, fetch: passFetch, basePath, ...(settings.config.prompts?.qa ? { instructions: settings.config.prompts.qa } : {}), ...(options.spell !== undefined ? { spell: options.spell } : {}), ...(options.qaExternal !== undefined ? { external: options.qaExternal } : {}) });
      for (const s of result.skipped) skipped.add(s);
      const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim() || undefined;
      const created = await svc.withScope(scope, async () => {
        const { threads } = await svc.threads(scope);
        const known = new Set(threads.filter((t) => t.qa).map((t) => t.qa!.key));
        let n = await svc.nextNumber(scope);
        const at = new Date().toISOString();
        const fresh = result.findings.filter((f) => !known.has(f.key)).map((f) => {
          let t = createThread({ scope, number: n++, page: { path, ...(title ? { title } : {}) }, anchor: f.anchor, meta: { url: `${origin}${path}` }, body: f.body, author: agent.id, at, known: [], agents: settings.config.agents });
          t = addAgentTags({ ...t, comments: [{ ...t.comments[0]!, kind: "agent" }], qa: { check: f.check, key: f.key } }, f.tags);
          return t;
        });
        await svc.writeThreads(fresh, commitMessages.qa(fresh.length, path), agentAuthor(agent));
        return fresh.length;
      });
      filed += created;
      checked.push({ path, title: title ?? path, findings: result.findings.length, filed: created });
    }
    return { checked, filed, skipped: [...skipped] };
  };
  /** QA as an agent runs it, in the scope its thread is in. */
  const qaFor = async (scope: string, target: "release" | { path: string }, agent: AgentConfig, origin: string): Promise<QaReport> => {
    const r = await ready();
    const settings = await r.service.settings();
    return runQa(r, settings, { scope, release: await r.service.readRelease(scope), target, agent, origin });
  };

  /** The content check (docs/content-formatting.md): how a scope's Markdown
   *  entries are written, as findings. The site's own collections and a
   *  corpus's Markdown entries, read on the scope's work branch; for a
   *  release, only the entries it changed, so a release answers for its
   *  own words and General updates for the site's. */
  const formattingOf = async (r: Ready, settings: Settings, scope: string): Promise<FormattingFinding[]> => {
    const svc = r.service;
    const branch = await svc.workBranch(scope);
    const entries = await ownCollections(settings.config.collections).bodies(svc.store, branch);
    if (r.corpus) {
      const data = (await r.corpus.on(svc.store, branch)).data;
      const taken = new Set(data.collections());
      const prefix = r.corpus.repoPath ? `${r.corpus.repoPath}/` : "";
      const mine = entries.filter((e) => !taken.has(e.id.slice(0, e.id.indexOf("/"))));
      entries.length = 0;
      entries.push(...mine);
      for (const name of taken) {
        const label = data.collection(name)?.label ?? name;
        for (const e of data.entries(name)) if (e.kind === "markdown") entries.push({ id: e.id, title: titleOf(e), group: label, file: `${prefix}${e.file}`, body: e.body });
      }
    }
    if (scope === "main") return checkFormatting(entries);
    const release = await svc.readRelease(scope);
    if (!release) return [];
    const changed = new Set((await svc.store.changes(await svc.baseOf(release), branch)).map((f) => f.path));
    return checkFormatting(entries.filter((e) => changed.has(e.file)));
  };
  /** The check's findings put in the scope's inbox, as the site's first
   *  agent: one review item a kind, updated in place, resolved when its
   *  finding is gone, and left as it is once someone dismissed it. A check
   *  that finds what the last one found writes nothing. */
  const fileFormatting = async (r: Ready, settings: Settings, scope: string): Promise<FormattingFinding[]> => {
    const svc = r.service;
    const findings = await formattingOf(r, settings, scope);
    const agent = defaultAgent(settings.config.agents);
    if (!agent) return findings;
    await svc.withScope(scope, async () => {
      const writes = reconcileFormatting((await svc.threads(scope)).threads, findings, { scope, next: await svc.nextNumber(scope), agent, at: new Date().toISOString() });
      await svc.writeThreads(writes, commitMessages.contentCheck(writes.length), agentAuthor(agent));
    });
    return findings;
  };
  /** The content check as an agent or `doctor` reads it: in words, filing nothing. */
  const formattingFor = async (scope: string): Promise<string> => {
    const r = await ready();
    return formattingWords(await formattingOf(r, await r.service.settings(), scope));
  };
  // The weekly content check: General updates' entries, once a week
  // while this process lives and once when it starts. Nothing records a
  // run, because a run that finds nothing new writes nothing.
  let lastContentCheck = 0;
  const WEEK_MS = 7 * 24 * 60 * 60_000;
  const contentCheckDue = (r: Ready, settings: Settings) => Date.now() - lastContentCheck > WEEK_MS && (!!settings.config.collections?.length || r.corpus !== null);
  const weeklyContentCheck = async (): Promise<void> => {
    lastContentCheck = Date.now();
    const r = await ready();
    await fileFormatting(r, await r.service.settings(), "main");
  };

  // The built-in agent: Outboard works an agent's queue itself when its runtime is builtin.
  let lastOrigin: string | null = null;
  let swept = false;
  const agentModel = options.agentModel === undefined ? writerModel() : options.agentModel;
  const agentDeps = async (): Promise<AgentDeps | null> => {
    if (!agentModel) return null;
    const r = await ready();
    const origin = options.localUrl ?? lastOrigin ?? outboardUrl ?? options.siteUrl ?? (await r.service.settings()).config.site.url;
    if (!origin) return null;
    const siteOrigin = origin.replace(/\/+$/, "");
    // On a hosted site the agent reads a draft's pages on its preview, waiting
    // for the build of its newest change.
    const pages = (branch: string, wait = true) => pagesOf(r.service.store, branch, siteOrigin, { waitMs: wait ? (options.previewWaitMs ?? 240_000) : 0, ...(options.previewPollMs !== undefined ? { pollMs: options.previewPollMs } : {}) });
    return { service: r.service, corpus: r.corpus, siteOrigin, pages, releasePages: (scope: string) => quickReleasePages(r, scope), qa: async (scope, target, agent) => qaReportWords(await qaFor(scope, target, agent, siteOrigin)), fetch: passFetch, capturer: r.capturer, basePath, model: agentModel, onWrite: () => (r.corpus?.refresh(), site.invalidate()) };
  };
  const runner = new AgentRunner(agentDeps, options.agentDispatch ? (job) => options.agentDispatch!({ ...job, ...(lastOrigin ? { origin: lastOrigin } : {}), sent: Date.now() }) : undefined);
  // An agent's quick turn goes first: one turn of its quick model
  // on the block the comment was left on. A clear, simple change is made
  // there and then; anything else, or no answer in time, goes to the
  // thinking model. The promise is the thread as the quick turn left it,
  // or null. Only for an agent Outboard itself runs, on the writer's key.
  const quickOf = (agent: AgentConfig | undefined): string | null => (agent && agentModel && runtimeOf(agent, true) === "builtin" && agent.quickModel !== "off" ? (agent.quickModel ?? quickModel()) : null);
  const quickDeps = (r: Ready, model: string, settings: Settings): QuickDeps | null => (r.corpus && agentModel ? { service: r.service, corpus: r.corpus, model: agentModel, quickModel: model, siteName: settings.config.site.name, onWrite: () => (r.corpus?.refresh(), site.invalidate()) } : null);
  /** A new comment's quick turn, asked for while the comment itself is
   *  being saved: `thread` is the comment as it will be written.
   *  Null when there is no quick path; else what it made, or null. */
  const pickEarly = (thread: Thread, settings: Settings): Promise<Picked | null> | null => {
    const agent = thread.agent?.state === "queued" ? settings.config.agents.find((a) => a.id === thread.agent!.id) : undefined;
    const model = quickOf(agent);
    // QA asked for runs by code: no turn to ask.
    // A message about Outboard's settings is the thinking run's: the quick turn has no settings to change.
    if (!agent || !model || thread.about || (!thread.request && !thread.review && qaAsk(requestOf(thread)))) return null;
    return ready()
      .then((r) => {
        const deps = quickDeps(r, model, settings);
        return deps ? pickFirst(deps, agent, thread) : null;
      })
      .catch(() => null);
  };
  // The writer's key can be set on a server where its SDK was never installed: asked once at start,
  // so the log says what to run and Settings doesn't call the built-in agent ready.
  let writerNeeds: string | null = null;
  if (options.agentModel === undefined)
    void writerMissing().then((missing) => {
      writerNeeds = missing;
      if (missing) console.error(`[outboard] ${missing}`);
    });
  const writerChoices = () => ({ ...choices("writer"), ...(writerNeeds ? { ready: false, needs: writerNeeds } : {}) });
  const modelChoices = () => ({ thinking: writerChoices(), quick: { ...writerChoices(), model: quickModel() } });
  /** A request that only asks for QA — "QA this page", "QA all
   *  the pages in this release" — runs it by code, with no model: QA mode's
   *  own function, as the agent asked, in the thread's scope. The agent
   *  picks the thread up, files the findings, and replies with what it
   *  found, resolved. Any agent, whoever runs its other work. */
  const qaDirect = async (thread: Thread, settings: Settings, agent: AgentConfig, asked: QaAsk): Promise<Thread | null> => {
    const r = await ready();
    const svc = r.service;
    const { scope, number } = thread;
    const began = Date.now();
    const author = agentAuthor(agent);
    const claimed = await svc.withScope(scope, async () => {
      const t = await svc.thread(scope, number);
      if (t.agent?.id !== agent.id || t.agent.state !== "queued" || t.resolved) return null;
      const next = agentStart(t, agent, new Date().toISOString());
      await svc.writeThread(next, [], commitMessages.start(number, agent.name), author);
      return next;
    });
    if (!claimed) return null;
    const origin = options.localUrl ?? lastOrigin ?? outboardUrl ?? options.siteUrl ?? settings.config.site.url ?? "";
    let said: string;
    let resolve = true;
    try {
      const target = "page" in asked ? (asked.page === "release" ? "release" : { path: claimed.page.path }) : { path: asked.path };
      if (!origin) throw new HttpError(400, "Outboard doesn’t know the site’s address yet, so it can’t load its pages to check them.");
      const release = await svc.readRelease(scope);
      said = qaReportWords(await runQa(r, settings, { scope, release, target, agent, origin }), target === "release" && scope !== "main" ? release?.name : undefined);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(`[outboard] QA for ${thread.id}:`, error);
      said = error instanceof HttpError ? error.message : "I couldn’t run QA just now. Try again in a moment, or from the QA sheet.";
      resolve = false;
    }
    return svc.withScope(scope, async () => {
      const t = await svc.thread(scope, number);
      const reply = agentReply(t, agent, said, "done", new Date().toISOString(), undefined, resolve);
      const next: Thread = reply.thread.agent ? { ...reply.thread, agent: { ...reply.thread.agent, timing: { queued: Math.max(0, began - Date.parse(t.agent?.requestedAt ?? new Date(began).toISOString())), ms: Date.now() - began, steps: [{ step: "qa", ms: Date.now() - began }] } } } : reply.thread;
      await svc.writeThread(next, [], commitMessages.reply(number), author);
      return next;
    });
  };
  const kickAgent = (thread: Thread, settings: Settings, ctx: HandleContext | undefined, early?: Promise<Picked | null> | null): Promise<Thread | null> => {
    const agent = thread.agent?.state === "queued" ? settings.config.agents.find((a) => a.id === thread.agent!.id) : undefined;
    const qa = agent && !thread.request && !thread.review && !thread.resolved ? qaAsk(requestOf(thread)) : null;
    if (agent && qa) {
      const done = qaDirect(thread, settings, agent, qa).catch((error) => (console.error("[outboard]", error instanceof Error ? error.message : error), null));
      background(async () => void (await done), ctx);
      return done;
    }
    const model = thread.about ? null : quickOf(agent);
    const decided: Promise<Thread | null> =
      agent && model
        ? ready().then(async (r) => {
            const deps = quickDeps(r, model, settings);
            if (!deps) return null;
            if (!early) return quickFirst(deps, agent, thread.id);
            const picked = await early;
            return picked ? applyPick(deps, agent, thread.id, picked) : null;
          })
        : Promise.resolve(null);
    if (agentModel) {
      background(async () => {
        const quick = await decided.catch(() => null);
        if (!quick) return void (await runner.kick(thread, settings.config.agents));
        // Its after picture follows the reply: here, or where the host runs an agent's long work.
        const reply = quick.comments.at(-1);
        // An answer changed nothing: no page to show.
        if (!agent || !reply || !reply.change) return;
        if (options.agentDispatch) await options.agentDispatch({ thread: quick.id, picture: reply.id, ...(lastOrigin ? { origin: lastOrigin } : {}), sent: Date.now() }).catch((error) => console.error(`[outboard] couldn’t ask for ${quick.id}’s picture:`, error));
        else {
          const deps = await agentDeps();
          if (deps) await pictureAfter(deps, agent, quick.id, reply.id);
        }
      }, ctx);
    }
    return decided.catch(() => null);
  };
  /** The quick change as the answer to the request that asked, when it comes in time; the run goes on either way. */
  const decidedWithin = async (decided: Promise<Thread | null>, fallback: Thread): Promise<Thread> => {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), QUICK_TIMEOUT_MS + 500));
    return (await Promise.race([decided, timeout])) ?? fallback;
  };

  const background = (task: () => Promise<void>, ctx: HandleContext | undefined) => {
    const p = task().catch((error) => console.error("[outboard]", error instanceof Error ? error.message : error));
    pending.add(p);
    void p.finally(() => pending.delete(p));
    ctx?.waitUntil?.(p);
  };

  // The site's Slack app: a mention asks an agent, as the Outboard
  // person whose email the Slack account has, with their role. The
  // conversation stays in Slack; the release is found again from the
  // metadata on Outboard's own replies in the thread.
  const slack = options.slack === undefined ? slackFromEnv() : options.slack;
  const slackApi = slack ? new SlackApi(slack) : null;
  let slackBot: Promise<string | null> | null = null;
  const answerSlack = async (ask: SlackAsk): Promise<void> => {
    if (!slackApi) return;
    const api = slackApi;
    const r = await ready();
    const svc = r.service;
    const settings = await svc.settings();
    const agents = settings.config.agents;
    const fallback = defaultAgent(agents)!;
    const say = (text: string, agent: AgentConfig = fallback, release = "") => api.post(ask.channel, ask.thread, text, { name: agent.name }, { release, agent: agent.id });
    // A quiet sign it was heard, taken off once it is answered.
    const heard = api.react(ask.channel, ask.ts, "eyes", true).then(() => true, () => false);
    try {
      slackBot ??= api.botUser().catch(() => null);
      const [bot, asker] = await Promise.all([slackBot, api.user(ask.user)]);
      const byEmail = (email: string | null) => (email ? settings.users.find((u) => u.email.toLowerCase() === email) : undefined);
      const person = asker.outside ? undefined : byEmail(asker.email);
      if (!person) return void (await say(`I take requests only from people on ${settings.config.site.name}’s team in Outboard. An admin can add you there, with the email your Slack account uses.`));
      const role = roleOf(settings.config, person);
      if (role.agent === "none") return void (await say("Your role in Outboard can comment, but not ask an agent for changes."));
      // The thread so far, and who is in it, by their Outboard handles where they have one.
      const history = ask.thread !== ask.ts ? await api.replies(ask.channel, ask.thread).catch(() => []) : [];
      const messages = history.some((m) => m.ts === ask.ts) ? history : [...history, { ts: ask.ts, user: ask.user, text: ask.text }];
      const handles = new Map<string, string>([[ask.user, person.handle]]);
      const others = [...new Set(messages.map((m) => m.user).filter((u): u is string => !!u && u !== bot && !handles.has(u)))].slice(0, 10);
      await Promise.all(
        others.map(async (id) => {
          const u = await api.user(id).catch(() => null);
          if (u) handles.set(id, byEmail(u.outside ? null : u.email)?.handle ?? u.name.replace(/\s+/g, " "));
        }),
      );
      const asked = fromSlack(ask.text, handles, bot);
      // The thread's release, while it is still a draft.
      const named = [...messages].reverse().find((m) => m.release)?.release;
      const open = (await svc.releases().catch(() => [] as Release[])).filter((x) => !x.published && !x.deleted && x.slug !== "main");
      let release: Release | null = (named && open.find((x) => x.slug === named)) || null;
      // The agent named in the ask, else the one already answering here, else the site's default.
      const mentioned = parseMentions(asked, agents.map((a) => a.id))[0];
      const before = [...messages].reverse().find((m) => m.agent)?.agent;
      const agent = agents.find((a) => a.id === mentioned) ?? agents.find((a) => a.id === before) ?? fallback;
      if (!agentModel || runtimeOf(agent) !== "builtin") return void (await say(`@${agent.id} works from a coding session, not from Outboard itself, so it can’t take requests from Slack. Mention it on the page in Outboard instead.`, agent, release?.slug ?? ""));
      const deps = await agentDeps();
      if (!deps) return void (await say("I can’t read the site yet: Outboard doesn’t know its address. An admin can set it in outboard.json.", agent, release?.slug ?? ""));
      const iso = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000).toISOString();
      const now = new Date().toISOString();
      const comments: Comment[] = messages.slice(-30).map((m, i) => ({
        id: `c${i + 1}`,
        author: m.user && m.user !== bot ? (handles.get(m.user) ?? m.user) : (m.agent ?? agent.id),
        ...(m.user && m.user !== bot ? {} : { kind: "agent" as const }),
        body: (m.ts === ask.ts ? asked : fromSlack(m.text, handles, bot)) || "(no words)",
        at: iso(m.ts),
      }));
      const thread: Thread = { $schema: "outboard-thread/v0.1", id: `slack/${ask.thread}`, scope: release?.slug ?? "main", number: 0, page: { path: "/" }, anchor: null, meta: {}, screenshot: null, tags: [], comments, agent: { id: agent.id, state: "working", requestedBy: person.handle, requestedAt: now, updatedAt: now, ...(role.agent === "content" ? { allow: "content" as const } : {}) }, resolved: null };
      const live = outboardUrl ?? options.siteUrl ?? (settings.config.site.url || null);
      const openIn = (slug: string) => (live && originOf(live) ? `${originOf(live)}${basePath}/handoff?scope=${slug}&path=%2F` : null);
      const footerOf = async (): Promise<{ text: string; ready: boolean }> => {
        if (!release) return { text: "", ready: true };
        const preview = svc.store.preview ? await svc.store.preview(release.branch).catch(() => null) : null;
        const state = !preview || preview.state === "failed" ? "none" : preview.url && preview.current ? "ready" : "building";
        return { text: `\n\n${releaseFooter(release, { url: preview?.url ?? null, state }, openIn(release.slug))}`, ready: state !== "building" };
      };
      let answered: { ts: string; text: string } | null = null;
      let changed = false;
      const conv: Conversation = {
        thread,
        where: "Slack",
        scope: release?.slug ?? null,
        releases: open.map((x) => ({ slug: x.slug, name: x.name })),
        use: async (slug) => {
          const chosen = open.find((x) => x.slug === slug);
          if (!chosen) throw new HttpError(404, `There is no open release “${slug}”.`);
          release = chosen;
          conv.scope = chosen.slug;
        },
        start: async () => {
          if (!role.edit) throw new HttpError(403, `@${person.handle}’s role in Outboard can’t start a release. Ask in a Slack thread that already has one, or ask someone whose role starts them.`);
          const made = await svc.createRelease(releaseName(asked), person);
          release = made;
          conv.scope = made.slug;
          changed = true;
          // Its proposed change, and any task that runs when a draft starts, as Outboard's own New release does.
          await Promise.allSettled([svc.propose(made, person), fireDraft(svc, "draft-created", { slug: made.slug, name: made.name })]);
          return made.slug;
        },
        post: async (body, state, opts) => {
          if (conv.scope && release) changed = true;
          const words = `${toMrkdwn(body)}${optionsText(opts)}`;
          const footer = await footerOf();
          const ts = await say(`${words}${footer.text}`, agent, release?.slug ?? "");
          if (state !== "progress") answered = footer.ready ? null : { ts, text: words };
        },
      };
      await runConversation(deps, agent, conv);
      // The preview was still building: its link replaces the note once it's ready.
      const pending = answered as { ts: string; text: string } | null;
      if (pending && changed && release && deps.pages) {
        await deps.pages(release.branch, true).catch(() => null);
        const footer = await footerOf();
        if (footer.ready) await api.update(ask.channel, pending.ts, `${pending.text}${footer.text}`, { release: release.slug, agent: agent.id }).catch(() => undefined);
      }
    } catch (error) {
      console.error("[outboard] Slack:", error instanceof Error ? error.message : error);
      await say(`I couldn’t finish this: ${error instanceof Error ? error.message.split("\n")[0] : "something went wrong"}. Mention me again to retry.`).catch(() => undefined);
    } finally {
      if (await heard) await api.react(ask.channel, ask.ts, "eyes", false).catch(() => undefined);
    }
  };

  // Scheduled tasks. Nothing records a run but its thread: what's
  // due is the newest slot no thread in General updates has filled. One tick
  // at a time in this process; across processes, the slot is checked again
  // inside the scope's lock, just before the thread is written.
  let ticking: Promise<string[]> | null = null;
  let lastTick = 0;
  const tick = (ctx?: HandleContext): Promise<string[]> => {
    lastTick = Date.now();
    ticking ??= (async () => {
      const r = await ready();
      const svc = r.service;
      const settings = await svc.settings();
      const scheduled = (settings.config.tasks ?? []).filter((t) => t.schedule && t.owner && !t.paused);
      if (scheduled.length === 0) return [];
      const filledIn = (threads: Thread[]) => new Set(threads.flatMap((t) => (t.task?.slot ? [`${t.task.id}@${t.task.slot}`] : [])));
      const now = Date.now();
      const filled = filledIn((await svc.threads("main")).threads);
      const opened: string[] = [];
      for (const task of scheduled) {
        const slot = dueSlot(task.schedule!, task.since, now, new Set([...filled].filter((k) => k.startsWith(`${task.id}@`)).map((k) => k.slice(task.id.length + 1))));
        if (!slot) continue;
        const owner = settings.users.find((u) => u.handle === task.owner);
        const role = owner ? roleOf(settings.config, owner) : null;
        if (!owner || !role || role.agent === "none") {
          console.warn(`[outboard] ${task.name} is due, but @${task.owner} can't ask agents for work any more: set its schedule again.`);
          continue;
        }
        if (!settings.config.agents.some((a) => a.id === task.agent)) {
          console.warn(`[outboard] ${task.name} is due, but asks @${task.agent}, who isn't an agent any more.`);
          continue;
        }
        const known = [...settings.users.map((u) => u.handle), ...settings.config.agents.map((a) => a.id)];
        const created = await svc.withScope("main", async () => {
          if (filledIn((await svc.threads("main")).threads).has(`${task.id}@${slot}`)) return null;
          const n = await svc.nextNumber("main");
          const at = new Date().toISOString();
          const thread: Thread = { ...createThread({ scope: "main", number: n, page: { path: "/" }, anchor: null, meta: {}, body: `@${task.agent} ${task.prompt}`, author: owner.handle, at, known, agents: settings.config.agents, allow: role.agent }), task: { id: task.id, name: task.name, slot } };
          await svc.writeThread(thread, [], commitMessages.task(n, task.name), userAuthor(owner));
          return thread;
        });
        if (!created) continue;
        filled.add(`${task.id}@${slot}`);
        opened.push(created.id);
        kickAgent(created, settings, ctx);
      }
      return opened;
    })().finally(() => {
      ticking = null;
    });
    return ticking;
  };

  // Triggers: a task whose words go out after something happens.
  // Like a schedule, nothing records a run but the run itself: a reply in
  // the thread carries the task (`comment.task`), a new chat message too
  // (`thread.task`), and what's still owed is read from the threads, again
  // inside the scope's lock just before the run is written.
  /** Who a task runs as, or why it can't run: its owner, still able to ask
   *  agents for work, asking an agent that's still there. */
  const runnerOf = (settings: Settings, task: TaskConfig): { owner: User; allow: NonNullable<ReturnType<typeof roleOf>>["agent"]; known: string[] } | null => {
    const owner = settings.users.find((u) => u.handle === task.owner);
    const role = owner ? roleOf(settings.config, owner) : null;
    if (!owner || !role || role.agent === "none") {
      console.warn(`[outboard] ${task.name} would run now, but @${task.owner} can't ask agents for work any more: set when it runs again.`);
      return null;
    }
    if (!settings.config.agents.some((a) => a.id === task.agent)) {
      console.warn(`[outboard] ${task.name} would run now, but asks @${task.agent}, who isn't an agent any more.`);
      return null;
    }
    return { owner, allow: role.agent, known: [...settings.users.map((u) => u.handle), ...settings.config.agents.map((a) => a.id)] };
  };
  /** The next task a thread owes a reply, posted as its owner. One at a
   *  time: its agent finishing is the write that brings the next. */
  const followUp = async (svc: OutboardService, scope: string, n: number, ctx?: HandleContext): Promise<void> => {
    const settings = await svc.settings();
    const triggered = (settings.config.tasks ?? []).filter((t) => t.on && t.owner && !t.paused);
    // An agent's former handles too: a reply written from older words still hands off.
    const agentIds = agentHandles(settings.config.agents);
    const posted = await svc.withScope(scope, async () => {
      const thread = await svc.thread(scope, n).catch(() => null);
      if (!thread) return null;
      // An agent's finished reply that mentions another agent hands it the
      // thread, before any task follows up: for the same person, with what
      // they may change.
      const said = handoffTo(thread, agentIds);
      const to = said ? settings.config.agents.find((a) => a.id === said || a.formerly?.includes(said))?.id : undefined;
      const from = thread.comments[thread.comments.length - 1]!;
      const fromAgent = settings.config.agents.find((a) => a.id === from.author);
      if (to && fromAgent && to !== fromAgent.id) {
        const at = new Date().toISOString();
        const was = thread.agent!;
        const next: Thread = { ...thread, agent: { id: to, state: "queued", requestedBy: was.requestedBy, requestedAt: at, updatedAt: at, ...(was.allow ? { allow: was.allow } : {}) } };
        await svc.writeThread(next, [], commitMessages.handoff(n, to), agentAuthor(fromAgent));
        return next;
      }
      for (const { task, event } of dueInThread(thread, triggered)) {
        const run = runnerOf(settings, task);
        if (!run) continue;
        const at = new Date().toISOString();
        const { thread: replied, comment } = addReply(thread, { body: `@${task.agent} ${task.prompt}`, author: run.owner.handle, at, known: run.known, agents: settings.config.agents, allow: run.allow });
        const marked = { ...comment, task: { id: task.id, name: task.name, event } };
        // A follow-up never reopens what someone resolved: its agent's reply may.
        const next: Thread = { ...replied, comments: [...replied.comments.slice(0, -1), marked], resolved: thread.resolved };
        await svc.writeThread(next, [], commitMessages.taskReply(n, task.name), userAuthor(run.owner));
        return next;
      }
      return null;
    });
    if (posted) kickAgent(posted, settings, ctx);
  };
  /** A draft's event: a new message in a chat, once per task and draft. */
  const fireDraft = async (svc: OutboardService, event: Extract<TaskEvent, "draft-created" | "draft-published">, draft: { slug: string; name: string }, ctx?: HandleContext): Promise<void> => {
    const settings = await svc.settings();
    const at = new Date().toISOString();
    const tasks = (settings.config.tasks ?? []).filter((t) => t.on?.event === event && t.owner && !t.paused && (!t.since || Date.parse(at) >= Date.parse(t.since)));
    const scope = event === "draft-created" ? draft.slug : "main";
    for (const task of tasks) {
      const run = runnerOf(settings, task);
      if (!run) continue;
      const created = await svc.withScope(scope, async () => {
        if ((await svc.threads(scope)).threads.some((t) => t.task?.id === task.id && t.task.event === event && t.task.draft?.slug === draft.slug)) return null;
        const n = await svc.nextNumber(scope);
        const thread: Thread = { ...createThread({ scope, number: n, page: { path: "/" }, anchor: null, meta: {}, body: `@${task.agent} ${task.prompt}`, author: run.owner.handle, at, known: run.known, agents: settings.config.agents, allow: run.allow }), task: { id: task.id, name: task.name, event, draft } };
        await svc.writeThread(thread, [], commitMessages.task(n, task.name), userAuthor(run.owner));
        return thread;
      });
      if (created) kickAgent(created, settings, ctx);
    }
  };

  // A person's MCP tool calls the routes in process, as them.
  const actingAs = new WeakMap<Request, string>();

  async function sessionUser(req: Request, r: Ready, settings: Settings): Promise<User | null> {
    const as = actingAs.get(req);
    if (as !== undefined) return settings.users.find((u) => u.email === as) ?? null;
    const token = parseCookies(req.headers.get("cookie"))[SESSION_COOKIE];
    const payload = await r.signer.verify(token, "session");
    const user = payload ? settings.users.find((u) => u.email === payload.email.toLowerCase()) : undefined;
    // Signed out of: this session only, the person's others go on.
    const ended = !!payload?.sid && !!user?.sessionsEnded?.some((e) => e.id === payload.sid);
    if (payload && user && !ended && !revoked(user, payload.iat ?? payload.exp - SESSION_TTL_MS)) return user;
    if (!options.identity) return null;
    const email = await options.identity(req);
    return typeof email === "string" ? (settings.users.find((u) => u.email === email.trim().toLowerCase()) ?? null) : null;
  }

  /** Whether a capture may load `target`: only the site's own pages —
   *  this server, the site, the live Outboard, a draft's preview. */
  async function capturable(r: Ready, target: string, here: string, siteUrl: string | undefined): Promise<boolean> {
    const origin = originOf(target);
    if (!origin) return false;
    const own = [here, options.localUrl, siteUrl, outboardUrl].map((o) => (o ? originOf(o) : null));
    if (own.includes(origin) || trustedOrigin(origin, { siteUrl, outboardUrl, previewUrl: process.env.OUTBOARD_PREVIEW_URL, releaseUrl: process.env.OUTBOARD_RELEASE_URL })) return true;
    // A hosted draft's preview, wherever its host put it.
    const preview = r.service.store.preview?.bind(r.service.store);
    if (!preview) return false;
    const branches = [GENERAL_BRANCH, ...(await r.service.releases().catch(() => [])).filter((x) => !x.published && !x.deleted).map((x) => x.branch)];
    for (const branch of branches) {
      const at = await preview(branch).catch(() => null);
      if (at?.url && originOf(at.url) === origin) return true;
    }
    return false;
  }

  /** A new session for them: its cookies on these headers. */
  async function startSession(req: Request, r: Ready, user: User, headers: Headers, from?: string): Promise<void> {
    const now = Date.now();
    const session = await r.signer.sign({ typ: "session", email: user.email, iat: now, exp: now + SESSION_TTL_MS, sid: base64url(crypto.getRandomValues(new Uint8Array(12))), ...(from ? { from } : {}) });
    for (const c of sessionCookies(req, session)) headers.append("Set-Cookie", c);
  }

  /** The origins a passkey may answer from: this one, and the site's. */
  function passkeyOrigins(url: URL, siteUrl: string | undefined): string[] {
    const out = [url.origin];
    if (siteUrl) {
      try {
        out.push(new URL(siteUrl).origin);
      } catch {
        /* not a URL */
      }
    }
    return out;
  }

  /** A passkey ceremony's challenge: the options' value, and its signed cookie. */
  async function challengeFor(req: Request, r: Ready, email?: string): Promise<{ challenge: string; cookie: string }> {
    const challenge = newChallenge();
    const token = await r.signer.sign({ typ: "challenge", c: challenge, ...(email ? { email } : {}), exp: Date.now() + CHALLENGE_TTL_MS });
    return { challenge, cookie: cookie(CHALLENGE_COOKIE, token, { maxAge: CHALLENGE_TTL_MS / 1000, httpOnly: true, secure: secureCookies(req), strict: true }) };
  }

  function clearChallenge(req: Request): string {
    return cookie(CHALLENGE_COOKIE, "", { maxAge: 0, httpOnly: true, secure: secureCookies(req), strict: true });
  }

  /** Mutations: JSON only, and from this origin when the browser says where from.
   *  A DELETE carries no body, so it has no type to check: no form can send
   *  one, and a page elsewhere can't either without a preflight we never answer. */
  function checkCsrf(req: Request, siteUrl: string | undefined): Response | null {
    const type = req.headers.get("content-type") ?? "";
    const bodiless = req.method === "DELETE" && (req.body === null || req.headers.get("content-length") === "0");
    if (!bodiless && !/^application\/json\b/i.test(type)) return fail(415, "Send JSON (Content-Type: application/json).");
    return checkOrigin(req, siteUrl);
  }

  function checkOrigin(req: Request, siteUrl: string | undefined): Response | null {
    const origin = req.headers.get("origin");
    if (!origin) return null;
    const allowed = new Set([new URL(req.url).origin]);
    if (siteUrl) {
      try {
        allowed.add(new URL(siteUrl).origin);
      } catch {
        /* not a URL */
      }
    }
    return allowed.has(origin) ? null : fail(403, "Cross-origin requests are refused.");
  }

  function secureCookies(req: Request): boolean {
    return new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  }

  function sessionCookies(req: Request, token: string | null): string[] {
    const secure = secureCookies(req);
    const maxAge = token ? SESSION_TTL_MS / 1000 : 0;
    return [cookie(SESSION_COOKIE, token ?? "", { maxAge, httpOnly: true, secure }), cookie(ON_COOKIE, token ? "1" : "", { maxAge, httpOnly: false, secure })];
  }

  async function serveAsset(name: string, url: URL): Promise<Response> {
    const spec = outboardFile(name)!;
    const bytes = name === "loader.js" ? await servedLoader(basePath, options.deployBranch ?? deployBranch()) : await readAsset(name);
    if (!bytes) {
      return fail(404, `${name} is not built yet: build the @nocodesupplyco/outboard package first.`);
    }
    // Asked for by its version (the loader's address for it): kept for good.
    const asked = url.searchParams.get("v");
    const cache = asked && asked === (await assetVersion(bytes)) ? IMMUTABLE : spec.cache;
    return new Response(bytes as BodyInit, { status: 200, headers: { "Content-Type": spec.type, "Cache-Control": cache, "Access-Control-Allow-Origin": "*", ...SECURITY_HEADERS } });
  }

  async function route(req: Request, sub: string, ctx: HandleContext | undefined): Promise<Response> {
    const method = req.method.toUpperCase();
    let url = new URL(req.url);
    /** This Outboard's own address, whoever's address the request was asked at. */
    const ownOrigin = url.origin;

    // Static files: no store, no session.
    if (method === "GET" || method === "HEAD") {
      const asset = sub.replace(/^\//, "");
      if (outboardFile(asset)) return serveAsset(asset, url);
      // The site's own code: built from its repository's files, never from a request.
      if (asset === "mods.js" && options.siteMods) {
        const built = await options.siteMods();
        if (!built) return fail(404, "This site has no outboard/mods/.");
        const cache = url.searchParams.get("v") === built.version ? IMMUTABLE : "no-cache";
        return new Response(built.bytes as BodyInit, { status: 200, headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": cache, ...SECURITY_HEADERS } });
      }
    }

    // MCP answers GET with 405 before anything else (contracts §5).
    if (sub === "/mcp") {
      if (method !== "POST") return new Response(JSON.stringify({ error: "Use POST: this MCP endpoint is stateless Streamable HTTP." }), { status: 405, headers: { Allow: "POST", "Content-Type": "application/json" } });
    }

    // Which commit this build serves: how another deployment of
    // the site — the one a draft is worked from — tells whether this
    // preview has the draft's newest change yet. Nothing to sign in for:
    // the branch its address already names, and a commit hash.
    // Asked on another deployment's behalf (a static host's rewrite), it
    // can't vouch for that build: it says nothing.
    if (sub === "/api/build" && method === "GET") {
      if (forwardedFrom(req)) return json({ branch: null, commit: null });
      return json({ branch: options.deployBranch ?? deployBranch() ?? null, commit: options.deployCommit ?? deployCommit() ?? null, ...(options.drafts === "on-request" ? { onRequest: true } : {}) });
    }

    // The site's Slack app: a mention, checked by Slack's signature,
    // answered at once and worked after, as a comment's agent run is.
    if (sub === "/slack/events") {
      if (!slack) return fail(404, "Slack isn’t set up here: set SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET.");
      if (method !== "POST") return new Response(JSON.stringify({ error: "Slack posts its events here." }), { status: 405, headers: { Allow: "POST", "Content-Type": "application/json" } });
      const raw = await requestText(req, 1024 * 1024);
      if (!(await verifySlack(req.headers, raw, slack.signingSecret))) return fail(401, "That isn’t signed by this site’s Slack app.");
      let payload: { type?: unknown; challenge?: unknown } | null;
      try {
        payload = JSON.parse(raw) as { type?: unknown; challenge?: unknown } | null;
      } catch {
        return fail(400, "Slack’s event isn’t JSON.");
      }
      if (payload?.type === "url_verification" && typeof payload.challenge === "string") return json({ challenge: payload.challenge });
      // Slack sends an event again when the first answer was slow: that one is already being worked.
      if (req.headers.get("x-slack-retry-num")) return new Response(null, { status: 200 });
      const ask = askOf(payload);
      if (ask) {
        lastOrigin ??= ownOrigin;
        const dispatch = options.agentDispatch;
        background(async () => void (dispatch ? await dispatch({ slack: ask, ...(lastOrigin ? { origin: lastOrigin } : {}), sent: Date.now() }) : await answerSlack(ask)), ctx);
      }
      return new Response(null, { status: 200 });
    }

    let r: Ready;
    try {
      r = await ready();
    } catch (error) {
      if (!(error instanceof NeedsToken)) throw error;
      const message = `Outboard isn’t finished setting up: it needs a GitHub token for ${error.repo}.`;
      if ((sub === "" || sub === "/") && (method === "GET" || method === "HEAD")) {
        const host = process.env.VERCEL ? "vercel" : options.githubRepo ? "cloudflare" : null;
        const html = signInPage({ base: basePath, siteName: "Outboard", next: "/", needsToken: { repo: error.repo, link: tokenLink(error.repo), host } });
        return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
      }
      return fail(503, message);
    }
    // A session reads the releases too: started beside the settings every
    // request waits on, so a cold start pays for the longer of the two, not
    // their sum. Only for a browser that says it is signed in.
    if (sub === "/api/session" && method === "GET" && parseCookies(req.headers.get("cookie"))[SESSION_COOKIE] !== undefined) void r.service.releases().catch(() => undefined);
    let settings: Settings;
    try {
      settings = await r.service.settings();
    } catch (error) {
      // The repository can't be read (a token that expired, a rate limit):
      // said as such, never as a session that ended.
      const reason = error instanceof Error ? error.message : String(error);
      console.error("[outboard] cannot read outboard.json or users.json:", reason);
      const message = "Outboard can’t reach the site’s repository right now, so it can’t sign anyone in. Try again in a few minutes.";
      if ((sub === "" || sub === "/") && (method === "GET" || method === "HEAD")) {
        const html = signInPage({ base: basePath, siteName: "Outboard", next: safeNext(url.searchParams.get("next")), signedInAs: null, error: null, problem: message });
        return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
      }
      return fail(503, message);
    }
    // Where the live Outboard runs. OUTBOARD_URL says so outright; the
    // site's own address (a framework's canonical `site`, outboard.json's
    // site.url) may name a domain the site hasn't moved to yet.
    const siteUrl = outboardUrl ?? options.siteUrl ?? (settings.config.site.url || undefined);

    // Forwarded from another deployment of the site: answered as if
    // asked there — its cookies, its sign-in handoffs, its pages — for the
    // site's own addresses only; any other is answered as here.
    const from = forwardedFrom(req);
    const forwarded = !!from && trustedOrigin(from.origin, { siteUrl, outboardUrl, previewUrl: process.env.OUTBOARD_PREVIEW_URL, releaseUrl: process.env.OUTBOARD_RELEASE_URL });
    let hereBranch: string | undefined;
    if (from && forwarded) {
      const body = method === "GET" || method === "HEAD" ? undefined : await requestBytes(req);
      url = new URL(`${url.pathname}${url.search}`, from.origin);
      req = new Request(url, { method, headers: req.headers, ...(body ? { body: body as BodyInit } : {}) });
      if (from.branch?.startsWith("outboard/")) hereBranch = from.branch;
    }
    /** Where someone signs in from a release's preview: the live
     *  site's handoff to this release and `next`, or null when this isn't a
     *  release's preview. A preview's own address is no place to sign in: a
     *  passkey belongs to the live site's name, and links lead there. The
     *  branch is only ever a release's slug, and the handoff goes only where
     *  Outboard knows the release renders. */
    const previewSignIn = async (next: string): Promise<string | null> => {
      const live = (siteUrl ? originOf(siteUrl) : null) ?? (outboardUrl ? originOf(outboardUrl) : null);
      const branch = from?.branch;
      if (!from || !live || from.origin === live || !branch?.startsWith("outboard/") || r.service.store.switchTo) return null;
      const scope = (await r.service.active(null, branch).catch(() => null))?.scope;
      return scope ? `${live}${basePath}/handoff?scope=${scope}&path=${encodeURIComponent(next)}` : null;
    };

    /** End the session this request's cookie holds, `only` when it is
     *  that person's: its id goes in users.json, after the answer. The session
     *  that ended, or null when there was none to end. */
    const endSession = async (asked: Request, only?: string) => {
      const session = await r.signer.verify(parseCookies(asked.headers.get("cookie"))[SESSION_COOKIE], "session");
      if (!session || (only !== undefined && session.email.toLowerCase() !== only.toLowerCase())) return null;
      const person = session.sid ? settings.users.find((u) => u.email === session.email.toLowerCase()) : undefined;
      if (session.sid && person && !person.sessionsEnded?.some((e) => e.id === session.sid)) {
        const ended = { id: session.sid, until: new Date(session.exp).toISOString() };
        background(() => r.service.endSession(person.handle, person.name, ended, userAuthor(person)), ctx);
      }
      return session;
    };

    // The sign-in page offers email where a link can reach someone: on a
    // developer's machine, or with a mailer and the site's address to point at.
    const offersEmail = () => local(req, ctx) || (!!r.mailer && linkOrigin(req, ctx, url, siteUrl) !== null);
    // The address this request names is believed only on a developer's
    // machine, where the site names none, or where it is one of the site's
    // own. Elsewhere a caller sets it: the site's address instead.
    const here = local(req, ctx) || !siteUrl || trustedOrigin(url.origin, { siteUrl, outboardUrl, previewUrl: process.env.OUTBOARD_PREVIEW_URL, releaseUrl: process.env.OUTBOARD_RELEASE_URL }) ? url.origin : (originOf(siteUrl) ?? url.origin);

    // Outboard as its own OAuth server: an app connects to /mcp from
    // its address alone, and works there as the person who allowed it.
    const oauth = await handleOAuth(req, sub, {
      signer: r.signer,
      base: basePath,
      origin: ownOrigin,
      users: settings.users,
      siteName: settings.config.site.name,
      revoked,
      sessionUser: () => sessionUser(req, r, settings),
      can: (user) => {
        const role = roleOf(settings.config, user);
        const can = ["read and leave comments", role.edit ? "change content" : null, role.edit ? "start releases" : null, role.publish ? "publish" : null].filter((x): x is string => !!x);
        return can.length > 1 ? `${can.slice(0, -1).join(", ")} and ${can.at(-1)}` : can[0]!;
      },
      crossOrigin: (req) => checkOrigin(req, siteUrl),
      page: (input, status = 200) => {
        const html = signInPage({ ...signInLook(settings.config, input.next ?? "/"), base: basePath, siteName: settings.config.site.name, theme: settings.config.theme, next: input.next ?? "/", problem: input.problem ?? null, consent: input.consent ?? null, email: offersEmail() });
        return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
      },
    });
    if (oauth) return oauth;

    if (sub === "/mcp") {
      const bad = checkOrigin(req, siteUrl);
      if (bad) return bad;
      const auth = req.headers.get("authorization") ?? "";
      const bearer = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
      const deps = {
        service: r.service,
        capturer: r.capturer,
        // A local agent (a Claude Code session beside the dev server) gets
        // the server it is talking to, whatever port outboard.json names —
        // the same rule as sign-in links. Remote agents get the site URL.
        siteUrl: async () => (local(req, ctx) || !siteUrl ? here : siteUrl),
        captureUrl: async () => options.localUrl ?? (local(req, ctx) || !siteUrl ? here : siteUrl),
        releasePages: (scope: string) => quickReleasePages(r, scope),
        capturable: (target: string) => capturable(r, target, here, siteUrl),
        qa: async (scope: string, target: "release" | { path: string }, agent: AgentConfig) => qaReportWords(await qaFor(scope, target, agent, options.localUrl ?? here)),
        formatting: formattingFor,
      };
      // An agent's key: its agent still in outboard.json, within its 90
      // days, and minted after the agent's `tokensFrom`.
      // A key names the handle its agent had when it was made: one renamed
      // since still finds it, and works as it is now.
      const agent = await r.signer.verify(bearer, "agent");
      const agentConfig = agent ? (settings.config.agents.find((a) => a.id === agent.agent) ?? settings.config.agents.find((a) => a.formerly?.includes(agent.agent))) : undefined;
      if (agent && agentConfig && agentKeyLive(agentConfig, agent)) return handleMcp(req, agentToolset({ ...agent, agent: agentConfig.id }, deps, req));
      // A person's token: refused once they leave users.json, or
      // when it was issued before their `tokensFrom`.
      const person = await r.signer.verify(bearer, "person");
      const user = person ? settings.users.find((u) => u.email === person.email) : undefined;
      if (person && user && !revoked(user, person.iat)) {
        const api = (method: string, path: string, body?: unknown, scope?: string) => {
          const headers = new Headers({ "Content-Type": "application/json" });
          if (scope) headers.set("Cookie", `${RELEASE_COOKIE}=${scope}`);
          const inner = new Request(new URL(`${basePath}${path}`, url.origin), { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
          actingAs.set(inner, user.email);
          return respond(inner, path.split("?")[0]!, ctx);
        };
        return handleMcp(req, personToolset({ service: r.service, user, api, siteUrl: deps.siteUrl }));
      }
      // The 401 names where an app learns to sign in (RFC 9728).
      return json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: agent ? "Unauthorized: this agent’s key expired or was ended, or the agent left outboard.json. An admin makes a new one in Settings → Connect your AI, or with `outboard token --agent <id>`." : person ? "Unauthorized: this token was revoked, or its person has left Outboard. Connect again from Settings → Connect your AI." : "Unauthorized: sign in with OAuth, or send `Authorization: Bearer <token>` — Settings → Connect your AI on the site, or `outboard token --agent <id>` for an agent." } },
        401,
        { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(ownOrigin, basePath)}"` },
      );
    }

    // The sign-in page.
    if ((sub === "" || sub === "/") && (method === "GET" || method === "HEAD")) {
      const user = await sessionUser(req, r, settings);
      const error = url.searchParams.get("error");
      const next = safeNext(url.searchParams.get("next"));
      // On a release's preview, someone who isn't signed in there signs in on
      // the live site, where their passkey and their links work, and comes
      // back to this page in this release through the handoff.
      const back = user ? null : await previewSignIn(next);
      if (back) return new Response(null, { status: 303, headers: { Location: back, "Cache-Control": "no-store" } });
      // Signed in on the live site, on the way to a release's preview: no Continue to press.
      if (user && !from && next.startsWith(`${basePath}/handoff?`)) return new Response(null, { status: 303, headers: { Location: next, "Cache-Control": "no-store" } });
      const html = signInPage({
        ...signInLook(settings.config, next),
        base: basePath,
        siteName: settings.config.site.name,
        theme: settings.config.theme,
        next,
        signedInAs: user?.name ?? null,
        error: error === "expired" || error === "unknown" || error === "sso" || error === "stranger" ? error : null,
        email: offersEmail(),
        // Nobody can sign in yet, and whoever set the deployment up can prove it.
        claim: !user && !forwarded && settings.users.length === 0 && !!r.setupCode,
        // Only at the site's own address, where the proxy stands.
        sso: !!options.sso && !!options.identity && !forwarded && (!siteUrl || originOf(siteUrl) === url.origin) ? options.sso : false,
      });
      return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
    }

    // A release preview's lock asks here: is this browser signed in,
    // or carrying the live Outboard's own pass for that preview? Nothing else
    // is said: 204 or 401.
    if (sub === "/api/gate" && method === "GET") {
      // A forwarded origin counts only when it is one of the site's own addresses.
      const at = (forwarded ? from?.origin : undefined) ?? url.origin;
      const pass = await r.signer.verify(parseCookies(req.headers.get("cookie"))[PASS_COOKIE], "pass");
      const ok = (pass && pass.aud === at) || (await sessionUser(req, r, settings));
      return new Response(null, { status: ok ? 204 : 401, headers: { "Cache-Control": "no-store", ...SECURITY_HEADERS } });
    }

    // Single sign-on: the address a proxy (Cloudflare Access) stands in
    // front of. Whoever `identity` says this is, when they are one of the
    // site's people, gets a session of Outboard's own and goes on; anyone else
    // goes back to the sign-in page, which says why.
    if (sub === "/sso" && method === "GET" && options.identity) {
      const next = safeNext(url.searchParams.get("next"));
      const email = await options.identity(req);
      const person = typeof email === "string" ? settings.users.find((u) => u.email === email.trim().toLowerCase()) : undefined;
      if (!person) return new Response(null, { status: 303, headers: { Location: `${basePath || "/"}?error=${typeof email === "string" ? "stranger" : "sso"}&next=${encodeURIComponent(next)}`, "Cache-Control": "no-store" } });
      const headers = new Headers({ Location: next, "Cache-Control": "no-store" });
      await startSession(req, r, person, headers);
      return new Response(null, { status: 303, headers });
    }

    if (sub === "/auth/callback" && method === "GET") {
      // A magic link, or a handoff from another of the site's deployments,
      // which only the origin it names may take.
      const token = url.searchParams.get("token");
      // A link an admin copied signs in only from a button on the
      // page, never on the GET: a chat app's link preview fetches it too.
      const invite = await r.signer.verify(token, "invite");
      if (invite) {
        const person = settings.users.find((u) => u.email === invite.email);
        const live = person && inviteLive(person, invite.iat);
        const html = signInPage({ ...signInLook(settings.config, "/"), base: basePath, siteName: settings.config.site.name, theme: settings.config.theme, next: "/", error: live ? null : "unknown", email: offersEmail(), ...(live ? { invite: { token: token!, name: person.name } } : {}) });
        return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
      }
      const handoff = await r.signer.verify(token, "handoff");
      // Signed in for a release's own address, but asked from its build's
      // workers.dev one: the build predates that address and didn't take
      // it, so every try would come round again. Say so instead.
      if (handoff && handoff.aud !== url.origin && process.env.OUTBOARD_PREVIEW_URL && process.env.OUTBOARD_RELEASE_URL && releaseAddresses(process.env.OUTBOARD_PREVIEW_URL, process.env.OUTBOARD_RELEASE_URL)?.open(url.origin) === handoff.aud) {
        const html = signInPage({ base: basePath, siteName: settings.config.site.name, theme: settings.config.theme, next: "/", signedInAs: null, error: null, problem: "This release was built before releases had their own address on this site, so it can’t be opened here yet. Bring the live site’s changes into the release so it builds again, then open it once more." });
        return new Response(html, { status: 409, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", ...SECURITY_HEADERS } });
      }
      const payload = handoff ? (handoff.aud === url.origin ? handoff : null) : await r.signer.verify(token, "link");
      const fallbackNext = safeNext(url.searchParams.get("next"));
      const found = payload ? settings.users.find((u) => u.email === payload.email.toLowerCase()) : undefined;
      const user = found && payload && !revoked(found, handoff ? handoff.exp - HANDOFF_TTL_MS : payload.exp - LINK_TTL_MS) ? found : undefined;
      if (!payload || !user) {
        const loc = `${basePath || "/"}?error=${payload ? "unknown" : "expired"}&next=${encodeURIComponent(fallbackNext)}`;
        return new Response(null, { status: 303, headers: { Location: loc, "Cache-Control": "no-store" } });
      }
      // Switched to a release that has no such page: its homepage, never a 404.
      const next = safeNext(payload.next);
      const headers = new Headers({ Location: handoff && (await gone(forwarded ? url.origin : (options.localUrl ?? url.origin), next)) ? "/" : next, "Cache-Control": "no-store" });
      await startSession(req, r, user, headers, handoff?.from);
      if (handoff && !r.service.store.switchTo && isScope(handoff.scope)) headers.append("Set-Cookie", releaseCookieFor(url, handoff.scope));
      return new Response(null, { status: 303, headers });
    }

    // To another of the site's deployments, signed in: a release's
    // preview, or back to the site. Only places Outboard itself knows of.
    if (sub === "/handoff" && method === "GET") {
      const user = await sessionUser(req, r, settings);
      const scope = url.searchParams.get("scope") ?? "";
      const next = safeNext(url.searchParams.get("path"));
      // Signed out: sign in, then on to the same handoff, so the release isn't lost.
      if (!user) return new Response(null, { status: 303, headers: { Location: `${basePath || "/"}?next=${encodeURIComponent(isScope(scope) ? `${basePath}/handoff?scope=${scope}&path=${encodeURIComponent(next)}` : next)}`, "Cache-Control": "no-store" } });
      if (!isScope(scope)) return fail(400, "`scope` must be a release slug or main.");
      if ((await r.service.branchFor(scope)) === null) return fail(404, `There is no release “${scope}”.`);
      const target = await elsewhere(r.service.store, await r.service.rendersOn(scope), siteUrl, url.origin);
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (!target) {
        if (!r.service.store.switchTo) headers.append("Set-Cookie", releaseCookieFor(url, scope));
        headers.set("Location", next);
        return new Response(null, { status: 303, headers });
      }
      const token = await r.signer.sign({ typ: "handoff", email: user.email, next, aud: target, scope, from: url.origin, exp: Date.now() + HANDOFF_TTL_MS });
      headers.set("Location", `${target}${basePath}/auth/callback?token=${encodeURIComponent(token)}`);
      return new Response(null, { status: 303, headers });
    }

    // The other half of signing out of a handed-over session: this
    // deployment's session for the same person ends, and the browser goes
    // back to the page it signed out on. Only with the token the sign-out
    // made, so no link from elsewhere can sign anyone out.
    if (sub === "/auth/signout" && method === "GET") {
      const asked = await r.signer.verify(url.searchParams.get("token"), "signout");
      if (!asked || asked.aud !== url.origin) return new Response(null, { status: 303, headers: { Location: basePath || "/", "Cache-Control": "no-store" } });
      const headers = new Headers({ Location: asked.back, "Cache-Control": "no-store" });
      if (await endSession(req, asked.email)) for (const c of sessionCookies(req, null)) headers.append("Set-Cookie", c);
      return new Response(null, { status: 303, headers });
    }

    // The new-page flow's blank canvas: the site's shell around an empty body.
    if (sub === "/new" && (method === "GET" || method === "HEAD")) {
      const asked = url.searchParams.get("path") ?? "";
      const user = await sessionUser(req, r, settings);
      if (!user) return new Response(null, { status: 303, headers: { Location: `${basePath || "/"}?next=${encodeURIComponent(`${basePath}/new?path=${encodeURIComponent(asked)}`)}`, "Cache-Control": "no-store" } });
      const path = cleanPagePath(asked, basePath);
      if (!path) return fail(400, "A new page needs a path like /careers: lowercase words joined by hyphens.");
      const origin = forwarded ? url.origin : (options.localUrl ?? here);
      // Already a page (the agent built it): go there.
      const existing = await fetchHtml(passFetch, `${origin}${path}`);
      if (existing !== null) return new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });
      const home = await fetchHtml(passFetch, `${origin}/`);
      const shell = home ?? `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title></title></head><body><main></main></body></html>`;
      return new Response(method === "HEAD" ? null : blankPage(shell, path, basePath), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS } });
    }

    if (!sub.startsWith("/api/")) return fail(404, "Not found.");

    // Scheduled tasks' tick, for a host's cron: no one signs in and
    // nothing is sent, because it only starts what is already due — calling
    // it early or often runs nothing extra.
    if (sub === "/api/tasks/tick" && method === "POST") {
      const bad = checkOrigin(req, siteUrl);
      if (bad) return bad;
      const opened = await tick(ctx);
      const r = await ready();
      if (contentCheckDue(r, await r.service.settings())) background(weeklyContentCheck, ctx);
      return json({ opened }, 200, { "Cache-Control": "no-store" });
    }

    const mutating = method !== "GET" && method !== "HEAD";
    if (mutating) {
      const bad = checkCsrf(req, siteUrl);
      if (bad) return bad;
    }

    if (sub === "/api/auth/start" && method === "POST") {
      const body = await readBody(req);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) return fail(400, "Enter an email address like name@example.com.");
      // Five links per address per 15 minutes.
      const now = Date.now();
      const recent = (sendLog.get(email) ?? []).filter((t) => now - t < LINK_TTL_MS);
      if (recent.length >= 5) return fail(429, "Too many sign-in links for this address. Wait a few minutes, then try again.");
      recent.push(now);
      sendLog.set(email, recent);
      prune(sendLog, now, LINK_TTL_MS);
      const isLocal = local(req, ctx);
      const origin = linkOrigin(req, ctx, url, siteUrl);
      // Asked before anyone is looked up, so the answer never says who has an account.
      if (!isLocal && r.mailer && !origin) return fail(503, "Outboard can’t email sign-in links until outboard.json names the site’s address (site.url). Sign in with a passkey, or ask an admin for a link.");
      const user = settings.users.find((u) => u.email === email);
      if (!user) {
        // Same answer either way, so the page never reveals who has an account.
        console.log(`[outboard] sign-in asked for ${email}, who is not in users.json`);
        return json({ ok: true });
      }
      if (!isLocal && !r.mailer) {
        // Nowhere to send it: a link is only ever shown or logged on a developer's machine.
        console.log(`[outboard] sign-in asked for ${email}; with no mailer set up, nothing was sent`);
        return json({ ok: true });
      }
      const token = await r.signer.sign({ typ: "link", email, next: safeNext(body.next), exp: now + LINK_TTL_MS });
      const link = `${origin}${basePath}/auth/callback?token=${encodeURIComponent(token)}`;
      if (r.mailer) {
        try {
          await r.mailer.sendMagicLink({ to: email, name: user.name, link, siteName: settings.config.site.name });
        } catch (error) {
          console.error("[outboard] mail failed:", error instanceof Error ? error.message : error);
          return fail(502, "The email could not be sent. Try again in a moment.");
        }
        return json({ ok: true });
      }
      console.log(`[outboard] sign-in link for ${user.name} <${email}>: ${link}`);
      // On the page only while the site has no live address: once outboard.json names one,
      // this server may be the live one behind a proxy on its own machine, and the link
      // stays in the terminal.
      return json(localSite(siteUrl) && localSite(outboardUrl) ? { ok: true, devLink: link } : { ok: true });
    }

    // A deployment nobody can sign in to yet (a site made from a deploy
    // button): the first person proves they set it up, with the GitHub token
    // they gave it, and becomes its admin. Open only while users.json is
    // empty; the token is the proof, so a guess is as hard as the token.
    if (sub === "/api/auth/claim" && method === "POST") {
      if (!r.setupCode || settings.users.length > 0) return fail(409, "This site is already set up. Ask its admin for a sign-in link.");
      const now = Date.now();
      const tries = (sendLog.get("\0claim") ?? []).filter((t) => now - t < LINK_TTL_MS);
      if (tries.length >= 10) return fail(429, "Too many tries. Wait a few minutes, then try again.");
      tries.push(now);
      sendLog.set("\0claim", tries);
      const body = await readBody(req);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
      const code = typeof body.code === "string" ? body.code.trim() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) return fail(400, "Enter an email address like name@example.com.");
      if (!name || name.length > 60) return fail(400, "Enter your name, up to 60 characters.");
      // Compared as digests, so the time it takes says nothing of the token.
      const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
      if (!code || !timingSafeEqual(await digest(code), await digest(r.setupCode))) return fail(403, "That isn’t the GitHub token this site was set up with. Paste the one you gave your host as OUTBOARD_GITHUB_TOKEN.");
      const taken = new Set(settings.config.agents.flatMap((a) => [a.id, ...(a.formerly ?? [])]));
      let handle = email.split("@")[0]!.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "admin";
      if (taken.has(handle)) handle = `${handle}-1`;
      // The address they claimed it at becomes the site's, unless outboard.json already names a real one.
      await r.service.claim({ email, name, handle }, localSite(siteUrl) ? url.origin : null);
      // The same page a copied link opens: Continue, then the offer to save a passkey, their way back in.
      const token = await r.signer.sign({ typ: "invite", email, iat: now, exp: now + LINK_TTL_MS });
      return json({ ok: true, then: `${basePath}/auth/callback?token=${encodeURIComponent(token)}` }, 200, { "Cache-Control": "no-store" });
    }

    if (sub === "/api/auth/signout" && method === "POST") {
      // The session itself ends, not just its cookie: its id goes in
      // users.json until it would have expired. The cookies go at once; the
      // commit follows in the background, so signing out never waits on git.
      const session = await endSession(req);
      const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
      for (const c of sessionCookies(req, null)) headers.append("Set-Cookie", c);
      // A session handed here from another deployment (a release's preview
      // from the live site) leaves the person signed in there, and a
      // locked page would hand them straight back in. So the browser goes on
      // to sign out there too, and back to the page it was on. A
      // preview's session from before sessions said where they came from
      // goes to the live site, where it was made.
      const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
      const there = session ? (session.from ?? (await previewSignIn("/").then((to) => (to ? originOf(to) : null)))) : null;
      let then: string | undefined;
      if (session && there && there !== url.origin) {
        const token = await r.signer.sign({ typ: "signout", email: session.email, aud: there, back: `${url.origin}${safeNext(body.next)}`, exp: Date.now() + HANDOFF_TTL_MS });
        then = `${there}${basePath}/auth/signout?token=${encodeURIComponent(token)}`;
      }
      return new Response(JSON.stringify({ ok: true, ...(then ? { then } : {}) }), { status: 200, headers });
    }

    // A copied sign-in link's Continue button.
    if (sub === "/api/auth/invite" && method === "POST") {
      const body = await readBody(req);
      const invite = await r.signer.verify(typeof body.token === "string" ? body.token : null, "invite");
      const person = invite ? settings.users.find((u) => u.email === invite.email) : undefined;
      if (!invite || !person || !inviteLive(person, invite.iat)) return fail(401, "That sign-in link is no longer valid. Ask an admin for a new one.");
      const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
      await startSession(req, r, person, headers);
      return new Response(JSON.stringify({ ok: true, passkeys: person.passkeys?.length ?? 0 }), { status: 200, headers });
    }

    // Signing in with a passkey: options with a challenge, then the
    // passkey's signature over it, checked against the key users.json holds.
    if (sub === "/api/auth/passkey/options" && method === "POST") {
      const { challenge, cookie: set } = await challengeFor(req, r);
      return json({ publicKey: requestOptions({ challenge, rpId: url.hostname }) }, 200, { "Set-Cookie": set, "Cache-Control": "no-store" });
    }
    if (sub === "/api/auth/passkey" && method === "POST") {
      const body = await readBody(req);
      const cred = (body.credential ?? {}) as Record<string, unknown>;
      const challenge = await r.signer.verify(parseCookies(req.headers.get("cookie"))[CHALLENGE_COOKIE], "challenge");
      const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
      headers.append("Set-Cookie", clearChallenge(req));
      const answer = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers });
      if (!challenge || challenge.email) return answer(400, { error: "That passkey request expired. Try again." });
      const id = assertionId(cred as never);
      const person = id ? settings.users.find((u) => u.passkeys?.some((p) => p.id === id)) : undefined;
      const passkey = person?.passkeys?.find((p) => p.id === id);
      if (!person || !passkey) return answer(401, { error: "Outboard doesn’t know this passkey. It may have been removed: ask an admin for a sign-in link." });
      const ok = await verifyAssertion(cred as never, passkey, challenge.c, passkeyOrigins(url, siteUrl));
      if (ok !== true) return answer(401, { error: ok });
      await startSession(req, r, person, headers);
      return answer(200, { ok: true, next: safeNext(body.next) });
    }

    const user = await sessionUser(req, r, settings);
    if (!user) {
      // A session that no longer signs in (its person removed, the secret
      // changed) drops its cookies, so the next page loads no overlay.
      const res = fail(401, "Sign in first.");
      const cookies = parseCookies(req.headers.get("cookie"));
      if (cookies[SESSION_COOKIE] !== undefined || cookies[ON_COOKIE] !== undefined) for (const c of sessionCookies(req, null)) res.headers.append("Set-Cookie", c);
      return res;
    }
    const role = roleOf(settings.config, user);
    const isAdmin = role.manage;
    // A host with no cron still runs its schedules: someone signed in
    // and working is the next best clock, at most every few minutes.
    if (Date.now() - lastTick > TICK_EVERY_MS && settings.config.tasks?.some((t) => t.schedule && !t.paused)) background(async () => void (await tick(ctx)), ctx);
    // The weekly content check rides the same clock.
    if (contentCheckDue(r, settings)) background(weeklyContentCheck, ctx);
    const svc = r.service;
    // Hosted (no checkout): the release each person works in is their cookie.
    const chosen = svc.store.switchTo ? undefined : (parseCookies(req.headers.get("cookie"))[RELEASE_COOKIE] ?? null);
    const activeScope = () => svc.active(chosen, hereBranch);
    const releaseCookie = (scope: string): Record<string, string> => (svc.store.switchTo ? {} : { "Set-Cookie": releaseCookieFor(url, scope) });
    const known = [...settings.users.map((u) => u.handle), ...settings.config.agents.map((a) => a.id)];

    // Search and the navigator (contracts §6): the site's pages as a
    // visitor reaches them, and the corpus when there is one.
    const siteOrigin = () => (forwarded ? url.origin : (options.localUrl ?? here));
    // The corpus as the active release holds it — through the store, unless
    // the release is the working tree.
    // Content is read and written on the active scope's work branch: a
    // release's, or general updates' draft.
    const activeCorpus = async () => (r.corpus ? r.corpus.on(svc.store, await svc.workBranch((await activeScope()).scope)) : null);
    // The site's own Markdown collections on the same branch; a corpus's collection of the same name wins.
    const own = ownCollections(settings.config.collections);
    const ownIndex = async (data: OutboardData | null) => {
      if (!own.any) return null;
      const found = await own.index(svc.store, await svc.workBranch((await activeScope()).scope));
      const taken = new Set(data?.collections() ?? []);
      return { collections: found.collections.filter((c) => !taken.has(c.name)), items: found.items.filter((i) => !taken.has(i.id.slice(0, i.id.indexOf("/")))) };
    };
    /** The index with the site's own collections in it. */
    const withOwn = async (index: ContentIndex, data: OutboardData | null): Promise<ContentIndex> => {
      const mine = await ownIndex(data);
      if (!mine || mine.collections.length === 0) return index;
      return { ...index, corpus: { collections: [...(index.corpus?.collections ?? []), ...mine.collections], items: [...(index.corpus?.items ?? []), ...mine.items] } };
    };
    // Pages nothing links to yet (a new page) are still found: where threads are.
    const seeds = async () => {
      const paths = new Set<string>();
      for (const scope of new Set(["main", (await activeScope()).scope])) {
        if ((await svc.branchFor(scope)) === null) continue;
        for (const t of (await svc.threads(scope)).threads) paths.add(t.page.path);
      }
      return [...paths].filter((p) => !p.startsWith(`${basePath}/`));
    };

    lastOrigin = here;
    if (!swept && agentModel) {
      swept = true;
      background(async () => {
        await Promise.allSettled(await runner.sweep(svc));
      }, ctx);
    }

    // Where a publish is on its way to the live site: live once the
    // site serves its commit or a newer one, else its build as the host
    // reports it, timed against the branch's last one. Asked every few
    // seconds by whoever published, until it's live.
    if (sub === "/api/published" && method === "GET") {
      const commit = url.searchParams.get("commit") ?? "";
      if (!/^[A-Za-z0-9][A-Za-z0-9._/@-]{0,199}$/.test(commit) || commit.includes("..")) return fail(400, "`commit` is required.");
      const liveOrigin = siteUrl ? originOf(siteUrl) : svc.store.switchTo ? null : url.origin;
      // The live site is this deployment: what it serves is its own build —
      // asked from a release's preview too, whose requests this deployment
      // answers as if there. Asking its own address over the network
      // reaches only its static files, so the build was never seen as live.
      const served = !liveOrigin ? null : liveOrigin === url.origin || liveOrigin === ownOrigin ? (options.deployCommit ?? deployCommit() ?? null) : await servedCommit(options.siteFetch ?? fetch, liveOrigin, basePath);
      const has = served !== null && (served === commit || (await svc.store.mergeBase(commit, served).then((b) => b === commit).catch(() => false)));
      if (has) return json({ state: "live" } satisfies PublishedBuild);
      // Everything since what it serves is Outboard's own files, which build
      // nothing: it's live already, and no build of it will come.
      if (served !== null) {
        const since = await svc.store.changes(served, commit).catch(() => null);
        if (since && since.length > 0 && since.every((f) => keptPath(svc.root, f.path))) return json({ state: "live" } satisfies PublishedBuild);
      }
      const built = svc.store.build ? await svc.store.build(commit, await svc.store.defaultBranch()).catch(() => null) : null;
      const answer: PublishedBuild = !built
        ? { state: served === null && !svc.store.build ? "live" : "waiting" }
        : built.state === "failed"
          ? { state: "failed" }
          : built.state === "ready"
            ? // Built, and nowhere to ask whether it's live yet: it is.
              { state: served === null ? "live" : "built" }
            : { state: "building", startedAt: built.startedAt, ...(built.typicalMs ? { typicalMs: built.typicalMs } : {}) };
      return json(answer);
    }

    if (sub === "/api/session" && method === "GET") {
      // The releases are read while the active one is worked out, not after.
      const allReleases = svc.releases();
      allReleases.catch(() => undefined);
      const active = await activeScope();
      const live = active.release && !active.release.published ? active.release : null;
      // General updates' draft exists before its first change, so it can say it has none.
      if (live?.slug === "main") await svc.workBranch("main").catch(() => undefined);
      // The active release's preview, and how many of the site's files it
      // changed (Outboard's own files are the conversation): the dock's Draft or
      // Live, and its Publish button.
      const [releases, preview, changed] = await Promise.all([
        allReleases,
        live && svc.store.preview ? svc.store.preview(live.branch).catch(() => null) : null,
        live ? svc.store.changes(await svc.baseOf(live), live.branch).then((files) => files.filter((f) => !keptPath(svc.root, f.path)).length).catch(() => null) : null,
      ]);
      // What general updates resolved before their draft began is live
      // already: null with nothing in draft, at no cost; else asked
      // of the draft's log, and left out rather than holding the session.
      const draftSince = live?.slug !== "main" ? undefined : changed === 0 ? null : changed === null ? undefined : await waitAtMost(svc.draftSince(), DRAFT_SINCE_MS).then((r) => r?.value).catch(() => undefined);
      // The site's own code, by the version the overlay asks for it at.
      const extension = options.siteModsVersion ?? (options.siteMods ? (await options.siteMods())?.version : undefined);
      return json({
        user: { ...publicUser(user), email: user.email, can: role, passkeys: passkeyList(user), ...(user.muted ? { muted: user.muted } : {}), ...(user.theme ? { theme: user.theme } : {}), ...(user.themeSettings ? { themeSettings: user.themeSettings } : {}) },
        users: settings.users.map(publicUser),
        // The default agent first: the overlay's "the agent" is the first it lists.
        agents: [...settings.config.agents].sort((a, b) => Number(b === defaultAgent(settings.config.agents)) - Number(a === defaultAgent(settings.config.agents))).map((a) => ({ id: a.id, name: a.name, runtime: agentModel || a.runtime === "session" ? runtimeOf(a) : "session", ...(a.avatar ? { avatar: a.avatar } : {}) })),
        tags: settings.config.tags,
        roles: settings.config.roles,
        site: settings.config.site,
        qaDescription: promptFor(settings.config, "qaDescription"),
        scope: active.scope,
        release: active.release && draftSince !== undefined ? { ...active.release, draftSince } : active.release,
        // A hosted site keeps each person's release in a cookie, and a
        // release's pages render on its preview build.
        hosted: !svc.store.switchTo,
        // Where visitors see the site: outboard.json's address, else a
        // hosted deployment's own; null locally with none, since nothing is live.
        live: siteUrl ? originOf(siteUrl) : svc.store.switchTo ? null : url.origin,
        preview,
        changed,
        releases,
        corpus: r.corpus !== null,
        // Whether Edit mode offers suggested rewrites: to a role that edits, with a writer.
        ...(rewriter && role.edit ? { rewrites: true } : {}),
        // Whether the release view offers a summary: to a role that edits or publishes, with a writer.
        ...(summarizer && (role.edit || role.publish) ? { summaries: true } : {}),
        // Whether Settings › People can email someone their link.
        ...(isAdmin ? { mail: !!r.mailer } : {}),
        ...(settings.config.theme ? { theme: settings.config.theme } : {}),
        ...(settings.config.ui ? { ui: settings.config.ui } : {}),
        ...(extension ? { extension } : {}),
      });
    }

    // Settings: the agents people mention, the writer's prompts and the theme,
    // read by anyone signed in, changed by a role that manages Outboard — one
    // commit to outboard.json as them, where Outboard reads it from.
    if (sub === "/api/settings" && method === "GET") return json({ ...(await svc.editableSettings()), models: modelChoices() });
    if (sub === "/api/settings" && method === "PUT") {
      if (!isAdmin) return fail(403, "Your role can’t change Outboard’s settings.");
      const body = await readBody(req, MAX_COMMENT_BYTES);
      // An agent's new picture arrives as a data URL in its `avatar`.
      const pictures = new Map<string, { bytes: Uint8Array; type: "webp" | "png" }>();
      const agents = Array.isArray(body.agents)
        ? body.agents.map((a: unknown) => {
            if (typeof a !== "object" || a === null) return a;
            const { avatar, id } = a as { avatar?: unknown; id?: unknown };
            if (typeof avatar !== "string" || !avatar.startsWith("data:")) return a;
            const pic = decodeDataUrl(avatar);
            pictures.set(String(id ?? "").trim().toLowerCase(), { bytes: pic.bytes, type: pic.type === "image/png" ? "png" : "webp" });
            const { avatar: _picture, ...rest } = a as Record<string, unknown>;
            return rest;
          })
        : body.agents;
      const patch = { ...(agents !== undefined ? { agents } : {}), ...(body.prompts !== undefined ? { prompts: body.prompts as Record<string, unknown> } : {}), ...(body.theme !== undefined ? { theme: body.theme } : {}), ...(body.tasks !== undefined ? { tasks: body.tasks } : {}), ...(body.siteSettings !== undefined ? { siteSettings: body.siteSettings } : {}) };
      return json({ ...(await svc.saveSettings(patch, settings.users.flatMap((u) => [u.handle, ...(u.formerly ?? [])]), userAuthor(user), pictures, user.handle)), models: modelChoices() });
    }

    // Skills: the site's root instructions and its skills, the
    // files every coding agent reads (AGENTS.md, .claude/skills/*/SKILL.md),
    // read by anyone signed in and changed by an admin — one commit as them
    // on the active draft, published with it.
    if (sub === "/api/skills" || sub.startsWith("/api/skills/")) {
      const branch = await svc.workBranch((await activeScope()).scope);
      const set = await readSkills(svc.store, branch);
      const view = (s: SkillSet) => ({ instructions: s.instructions, skills: s.skills.map((k) => ({ ...k, title: skillTitle(k.id) })) });
      if (method === "GET" && sub === "/api/skills") return json(view(set), 200, { "Cache-Control": "no-store" });
      if (!isAdmin) return fail(403, "Only an admin can change skills.");
      const skillRoute = /^\/api\/skills\/([a-z0-9-]{1,64})$/.exec(sub);
      let edit: SkillEdit | null = null;
      if (sub === "/api/skills/instructions" && method === "PUT") {
        const body = await readBody(req, MAX_JSON_BYTES);
        edit = editInstructions(set, typeof body.text === "string" ? body.text : "");
      } else if (sub === "/api/skills" && method === "POST") {
        edit = editSkill(set, null, await readBody(req, MAX_JSON_BYTES), null);
      } else if (skillRoute && method === "PUT") {
        const id = skillRoute[1]!;
        const at = set.skills.find((k) => k.id === id);
        const before = at ? await svc.store.read(branch, at.path) : null;
        edit = editSkill(set, id, await readBody(req, MAX_JSON_BYTES), before ? new TextDecoder().decode(before) : null);
      } else if (skillRoute && method === "DELETE") {
        const id = skillRoute[1]!;
        const at = set.skills.find((k) => k.id === id);
        // Its folder wherever it is, so a copy in the other place doesn't take its turn.
        edit = deleteSkill(set, id, at ? (await Promise.all(SKILL_DIRS.map((d) => svc.store.tree(branch, `${d}/${id}`).catch(() => [] as string[])))).flat() : []);
      }
      if (!edit) return fail(405, "Not a skills request.");
      if (!edit.ok) return fail(edit.status, edit.error);
      await svc.store.commit(branch, edit.changes, edit.message, userAuthor(user));
      return json({ ...view(await readSkills(svc.store, branch)), ...(edit.id ? { id: edit.id } : {}) });
    }

    // People: everyone who can sign in, as an admin edits them, and
    // each person's own name and picture — users.json, one commit each.
    if (sub === "/api/users" && method === "GET") {
      if (!isAdmin) return fail(403, "Your role can’t see who can sign in.");
      return json({ users: await svc.userEntries() });
    }
    if (sub === "/api/users" && method === "PUT") {
      if (!isAdmin) return fail(403, "Your role can’t change who can sign in.");
      const body = await readBody(req);
      return json({ users: await svc.saveUsers(body.users, userAuthor(user)) });
    }
    if (sub === "/api/me" && method === "PUT") {
      const body = await readBody(req, MAX_COMMENT_BYTES);
      const change: { name?: string; handle?: string; picture?: { bytes: Uint8Array; type: "webp" | "png" } | null; muted?: NotificationKind[]; theme?: string | null; themeSettings?: Record<string, Record<string, string>> } = {};
      // Their theme and its settings: theirs on every device; null goes back to the site's.
      if (body.theme !== undefined) {
        if (body.theme !== null && (typeof body.theme !== "string" || !THEME_NAME.test(body.theme))) return fail(400, "`theme` is a theme's name, or null for the site's.");
        change.theme = body.theme as string | null;
      }
      if (body.themeSettings !== undefined) {
        if (typeof body.themeSettings !== "object" || body.themeSettings === null || Array.isArray(body.themeSettings)) return fail(400, "`themeSettings` is an object: a theme's name, then its settings.");
        change.themeSettings = normalizeThemeSettings(body.themeSettings);
      }
      // A new handle: checked against everyone's, now and before, as users.json is written.
      if (body.handle !== undefined) {
        if (typeof body.handle !== "string") return fail(400, "`handle` is a string.");
        change.handle = body.handle.trim().toLowerCase().replace(/^@/, "");
      }
      // The kinds of notification they turned off: known kinds only.
      if (body.muted !== undefined) {
        if (!Array.isArray(body.muted) || body.muted.some((k) => !NOTIFICATION_KINDS.includes(k as NotificationKind))) return fail(400, "`muted` is a list of notification kinds.");
        change.muted = normalizeMuted(body.muted);
      }
      if (body.name !== undefined) {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name || name.length > MAX_USER_NAME) return fail(400, `A name is 1 to ${MAX_USER_NAME} characters.`);
        change.name = name;
      }
      if (body.avatar === null) change.picture = null;
      else if (body.avatar !== undefined) {
        const pic = decodeDataUrl(body.avatar);
        change.picture = { bytes: pic.bytes, type: pic.type === "image/png" ? "png" : "webp" };
      }
      const me = await svc.saveMe(user, change, userAuthor(user));
      return json({ user: { ...publicUser(me), email: me.email, can: role, ...(me.muted ? { muted: me.muted } : {}), ...(me.theme ? { theme: me.theme } : {}), ...(me.themeSettings ? { themeSettings: me.themeSettings } : {}) } });
    }
    // Your passkeys: save one on this device, or remove one.
    if (sub === "/api/passkeys/options" && method === "POST") {
      const { challenge, cookie: set } = await challengeFor(req, r, user.email);
      const publicKey = creationOptions({ challenge, rpId: url.hostname, siteName: settings.config.site.name, userId: await userHandle(user.email), email: user.email, name: user.name, exclude: user.passkeys ?? [] });
      return json({ publicKey }, 200, { "Set-Cookie": set, "Cache-Control": "no-store" });
    }
    if (sub === "/api/passkeys" && method === "POST") {
      const body = await readBody(req);
      const challenge = await r.signer.verify(parseCookies(req.headers.get("cookie"))[CHALLENGE_COOKIE], "challenge");
      if (!challenge || challenge.email !== user.email) return fail(400, "That passkey request expired. Try again.");
      const made = await verifyRegistration((body.credential ?? {}) as never, challenge.c, passkeyOrigins(url, siteUrl));
      if (typeof made === "string") return fail(400, made);
      if (settings.users.some((u) => u.passkeys?.some((p) => p.id === made.id))) return fail(409, "That passkey is saved already.");
      const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : "Passkey";
      const me = await svc.savePasskey(user, { add: { ...made, name, added: new Date().toISOString() } }, userAuthor(user));
      const res = json({ passkeys: passkeyList(me) });
      res.headers.append("Set-Cookie", clearChallenge(req));
      return res;
    }
    if (sub.startsWith("/api/passkeys/") && method === "DELETE") {
      const id = decodeURIComponent(sub.slice("/api/passkeys/".length));
      const me = await svc.savePasskey(user, { remove: id }, userAuthor(user));
      return json({ passkeys: passkeyList(me) });
    }

    // An admin's ways in for someone: a sign-in link to copy and send
    // however they like, and signing them out everywhere.
    const personRoute = /^\/api\/users\/([a-z0-9-]+)\/(link|signout)$/.exec(sub);
    if (personRoute && method === "POST") {
      if (!isAdmin) return fail(403, "Your role can’t sign people in or out.");
      const person = settings.users.find((u) => u.handle === personRoute[1]);
      if (!person) return fail(404, `@${personRoute[1]} can’t sign in.`);
      if (personRoute[2] === "signout") {
        await svc.signOutEverywhere(person.handle, person.name, userAuthor(user));
        return json({ ok: true });
      }
      // `send: true` emails it instead, when a mailer is set up.
      const body = await readBody(req);
      if (body.send === true && !r.mailer) return fail(409, "Outboard can’t send email here. Copy the link and send it yourself.");
      const now = Date.now();
      const token = await r.signer.sign({ typ: "invite", email: person.email, iat: now, exp: now + INVITE_TTL_MS });
      const origin = linkOrigin(req, ctx, url, siteUrl);
      if (!origin) return fail(409, "Set the site’s address first (site.url in outboard.json): a sign-in link always points at it, never at whatever address a request names.");
      const link = `${origin}${basePath}/auth/callback?token=${encodeURIComponent(token)}`;
      const expires = new Date(now + INVITE_TTL_MS).toISOString();
      if (body.send === true) {
        try {
          await r.mailer!.sendMagicLink({ to: person.email, name: person.name, link, siteName: settings.config.site.name, invite: { from: user.name } });
        } catch (error) {
          console.error("[outboard] mail failed:", error instanceof Error ? error.message : error);
          return fail(502, `The email to ${person.email} couldn’t be sent. Copy the link and send it yourself.`);
        }
        return json({ sent: person.email, expires }, 200, { "Cache-Control": "no-store" });
      }
      return json({ link, expires }, 200, { "Cache-Control": "no-store" });
    }

    if (sub.startsWith("/api/avatars/") && method === "GET") {
      const name = sub.slice("/api/avatars/".length);
      const bytes = await svc.avatar(name);
      if (!bytes) return fail(404, "No such picture.");
      // Named by its content: the same name is always the same picture.
      return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": name.endsWith(".png") ? "image/png" : "image/webp", "Cache-Control": "private, max-age=31536000, immutable", ...SECURITY_HEADERS } });
    }

    // An agent's key, minted when an admin asks for it — never sent
    // with every session — for the active scope, and good for 90 days or
    // until its agent's keys are ended.
    const agentRoute = /^\/api\/agents\/([a-z0-9-]+)\/(token|revoke)$/.exec(sub);
    if (agentRoute && method === "POST") {
      if (!isAdmin) return fail(403, "Your role can’t make or end an agent’s keys.");
      const agent = settings.config.agents.find((a) => a.id === agentRoute[1]);
      if (!agent) return fail(404, `There is no agent @${agentRoute[1]}.`);
      if (agentRoute[2] === "revoke") {
        await svc.endAgentKeys(agent.id, userAuthor(user));
        return json({ ok: true });
      }
      const now = Date.now();
      const token = await r.signer.sign({ typ: "agent", agent: agent.id, scope: (await activeScope()).scope, iat: now, exp: now + AGENT_TOKEN_TTL_MS });
      const mcpUrl = `${ownOrigin}${basePath}/mcp`;
      return json({ url: mcpUrl, token, command: connectCommand(mcpUrl, token, `outboard-${agent.id}`), expires: new Date(now + AGENT_TOKEN_TTL_MS).toISOString() }, 200, { "Cache-Control": "no-store" });
    }

    // Claude Code as me: a person token and the command that uses it.
    if (sub === "/api/connect" && method === "POST") {
      const now = Date.now();
      const token = await r.signer.sign({ typ: "person", email: user.email, iat: now, exp: now + PERSON_TOKEN_TTL_MS });
      const mcpUrl = `${ownOrigin}${basePath}/mcp`;
      return json({ url: mcpUrl, token, command: connectCommand(mcpUrl, token) });
    }

    if (sub === "/api/threads" && method === "GET") {
      const scope = url.searchParams.get("scope") ?? (await activeScope()).scope;
      if (!isScope(scope)) return fail(400, "`scope` must be a release slug or main.");
      const { threads, version } = await svc.threads(scope);
      const etag = `W/"${version.replace(/[^A-Za-z0-9:._/-]/g, "")}"`;
      if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
      return json({ scope, threads }, 200, { ETag: etag, "Cache-Control": "no-cache" });
    }

    if (sub === "/api/threads" && method === "POST") {
      const body = await readBody(req, MAX_COMMENT_BYTES);
      const page = cleanPage(body.page);
      const anchor = cleanAnchor(body.anchor);
      const request = cleanRequest(body.request, page, anchor);
      // Started from Settings › Ask an agent: a mark on the message, for someone who manages Outboard.
      if (body.about !== undefined && body.about !== "settings") return fail(400, "`about` can only be \"settings\".");
      if (body.about && !isAdmin) return fail(403, "Your role can’t ask an agent to change Outboard’s settings.");
      const about = body.about ? ("settings" as const) : undefined;
      const meta = cleanMeta(body.meta);
      const uploads = decodeUploads(body.files);
      const shot = body.screenshot === undefined || body.screenshot === null ? null : decodeDataUrl(body.screenshot);
      // A pin and its picture say something without words, as files do.
      const text = cleanBody(body.body, uploads.length > 0 || (shot !== null && anchor !== null));
      const scope = body.scope === undefined ? (await activeScope()).scope : scopeParam(String(body.scope));
      if (request && role.agent === "none") return fail(403, "Your role can comment, but not ask for new pages.");
      await svc.requireBranch(scope);
      const write = (n: number, at: string) => {
        const screenshot = shot ? screenshotName(n, shot.type) : null;
        const names = attachmentNames(n, "c1", uploads.map((f) => f.name));
        return { screenshot, names, thread: createThread({ scope, number: n, page, anchor, meta, body: text, author: user.handle, at, known, agents: settings.config.agents, screenshot, attachments: names, allow: role.agent, ...(request ? { request } : {}), ...(about ? { about } : {}) }) };
      };
      // Its agent's quick turn is asked now, while the comment is saved.
      const early = pickEarly(write(0, new Date().toISOString()).thread, settings);
      const created = await svc.withScope(scope, async () => {
        const n = await svc.nextNumber(scope);
        const at = new Date().toISOString();
        const { screenshot, names, thread: fresh } = write(n, at);
        let thread = fresh;
        if (!r.tagger) thread = addAgentTags(thread, keywordTagger(tagRequestFor(thread, settings.config.tags)));
        const files = [...(shot && screenshot ? [{ name: screenshot, bytes: shot.bytes }] : []), ...uploads.map((f, i) => ({ name: names[i]!, bytes: f.bytes }))];
        await svc.writeThread(thread, files, commitMessages.comment(n, page.path), userAuthor(user));
        return thread;
      });
      const decided = kickAgent(created, settings, ctx, early);
      if (r.tagger) {
        const tagger = r.tagger;
        background(async () => {
          const names = (await tagger(tagRequestFor(created, settings.config.tags, settings.config.prompts?.tagging))).filter((t) => settings.config.tags.includes(t));
          if (names.length === 0) return;
          const agent = defaultAgent(settings.config.agents)!;
          await svc.withScope(scope, async () => {
            const current = await svc.thread(scope, created.number);
            const next = addAgentTags(current, names);
            if (next.tags.length === current.tags.length) return;
            await svc.writeThread(next, [], commitMessages.tag(created.number), agentAuthor(agent));
          });
        }, ctx);
      }
      if (early) {
        // The change is the answer: the page shows the change now, and its commit and reply follow.
        const picked = await Promise.race([early, new Promise<null>((resolve) => setTimeout(() => resolve(null), QUICK_TIMEOUT_MS + 500))]);
        if (!picked) return json(created, 201);
        // Where the commit is quick (a local repository), the reply comes with it.
        const done = await Promise.race([decided, new Promise<null>((resolve) => setTimeout(() => resolve(null), 300))]);
        return json(done ?? (picked.change ? { ...created, coming: picked.change } : created), 201);
      }
      return json(await decidedWithin(decided, created), 201);
    }

    // Run a task now: its words, as a message in the active release's
    // chat from whoever pressed it, mentioning its agent — so the run is a
    // chat thread like any other, and their role decides what it may change.
    const taskRoute = /^\/api\/tasks\/([a-z0-9-]{1,40})\/run$/.exec(sub);
    if (taskRoute && method === "POST") {
      const task = settings.config.tasks?.find((t) => t.id === taskRoute[1]);
      if (!task) return fail(404, "There’s no such task any more.");
      if (role.agent === "none") return fail(403, "Your role can comment, but not ask agents for work.");
      if (!settings.config.agents.some((a) => a.id === task.agent)) return fail(409, `“${task.name}” asks @${task.agent}, who isn’t an agent any more. Choose another on its page.`);
      const body = await readBody(req);
      const page = cleanPage(body.page ?? { path: "/" });
      const meta = cleanMeta(body.meta);
      const scope = (await activeScope()).scope;
      await svc.requireBranch(scope);
      const created = await svc.withScope(scope, async () => {
        const n = await svc.nextNumber(scope);
        const at = new Date().toISOString();
        const thread: Thread = { ...createThread({ scope, number: n, page, anchor: null, meta, body: `@${task.agent} ${task.prompt}`, author: user.handle, at, known, agents: settings.config.agents, allow: role.agent }), task: { id: task.id, name: task.name } };
        await svc.writeThread(thread, [], commitMessages.task(n, task.name), userAuthor(user));
        return thread;
      });
      kickAgent(created, settings, ctx);
      return json(created, 201);
    }

    // A review item's decision: one of its actions, or null to undo it.
    const reviewRoute = /^\/api\/threads\/([^/]+)\/([^/]+)\/review$/.exec(sub);
    if (reviewRoute && method === "POST") {
      const scope = scopeParam(decodeURIComponent(reviewRoute[1]!));
      const n = threadNumber(reviewRoute[2]!);
      const body = await readBody(req);
      if (body.action !== null && (typeof body.action !== "string" || body.action.length > 40)) return fail(400, "`action` must be an action's label, or null.");
      const label = body.action as string | null;
      const updated = await svc.withScope(scope, async () => {
        const thread = await svc.thread(scope, n);
        let next: Thread;
        try {
          next = decideReview(thread, { label, by: user.handle, at: new Date().toISOString(), known, agents: settings.config.agents, allow: role.agent });
        } catch (error) {
          if (error instanceof ReviewError) throw new HttpError(409, error.message);
          throw error;
        }
        await svc.writeThread(next, [], reviewMessages.decide(n, label), userAuthor(user));
        return next;
      });
      kickAgent(updated, settings, ctx);
      return json(updated);
    }

    const threadRoute = /^\/api\/threads\/([^/]+)\/([^/]+)(\/comments(?:\/([^/]+))?)?$/.exec(sub);
    if (threadRoute) {
      const scope = scopeParam(decodeURIComponent(threadRoute[1]!));
      const n = threadNumber(threadRoute[2]!);
      const commentsPart = threadRoute[3];
      const commentId = threadRoute[4];

      if (commentsPart && !commentId && method === "POST") {
        const body = await readBody(req, MAX_COMMENT_BYTES);
        const uploads = decodeUploads(body.files);
        const ref = cleanRef(body.ref);
        const text = cleanBody(body.body, uploads.length > 0 || ref !== null);
        const updated = await svc.withScope(scope, async () => {
          const thread = await svc.thread(scope, n);
          const names = attachmentNames(n, nextCommentId(thread.comments), uploads.map((f) => f.name));
          const at = new Date().toISOString();
          let { thread: next, comment } = addReply(thread, { body: text, author: user.handle, at, known, agents: settings.config.agents, allow: role.agent, attachments: names, ...(ref ? { ref } : {}) });
          // The thread's agent keeps following it: without a writer to
          // ask, a reply that reads as a request reaches it at once.
          const follows = role.agent === "none" ? null : followerOf(next, comment, settings.config.agents);
          // Its answer shows under the reply: a no is "Seen by" it.
          if (follows && !r.follower) next = keywordFollower(followRequest(next, comment, follows, settings.config.agents)) ? queueFollow(next, follows, comment, at, role.agent as "anything" | "content") : passReply(next, comment.id);
          // With a writer, it reads the reply while the reply is saved: its answer is ready as the commit lands.
          const reading = follows && r.follower ? r.follower(followRequest(next, comment, follows, settings.config.agents)) : null;
          reading?.catch(() => undefined);
          await svc.writeThread(next, uploads.map((f, i) => ({ name: names[i]!, bytes: f.bytes })), commitMessages.reply(n), userAuthor(user));
          return { next, comment, follows: reading ? follows : null, reading };
        });
        const decided = kickAgent(updated.next, settings, ctx);
        // With a writer, the reply is saved and shown at once, and a yes
        // queues the agent a moment later.
        if (updated.follows && updated.reading) {
          const { follows, comment, reading } = updated;
          const allow = role.agent as "anything" | "content";
          background(async () => {
            const yes = await reading;
            const queued = await svc.withScope(scope, async () => {
              const current = await svc.thread(scope, n);
              // Only while it still applies: the reply is there and still the newest word.
              const still = current.comments.find((c) => c.id === comment.id);
              if (!still || followerOf(current, still, settings.config.agents)?.id !== follows.id) return null;
              if (current.comments.slice(current.comments.indexOf(still) + 1).some((c) => c.kind !== "system")) return null;
              const next = yes ? queueFollow(current, follows, still, new Date().toISOString(), allow) : passReply(current, still.id);
              await svc.writeThread(next, [], yes ? commitMessages.follow(n, follows.name) : commitMessages.passed(n, follows.name), userAuthor(user));
              return yes ? next : null;
            });
            if (queued) kickAgent(queued, settings, ctx);
          }, ctx);
        }
        return json(await decidedWithin(decided, updated.next));
      }

      if (commentsPart && commentId && method === "PATCH") {
        if (!/^c[0-9]{1,6}$/.test(commentId)) return fail(404, "Not found.");
        const body = await readBody(req);
        const text = cleanBody(body.body);
        const updated = await svc.withScope(scope, async () => {
          const thread = await svc.thread(scope, n);
          const comment = thread.comments.find((c) => c.id === commentId);
          if (!comment) throw new HttpError(404, "That comment is gone.");
          // Words are their author's: an admin may delete them, never rewrite them.
          if (comment.author !== user.handle || comment.kind) throw new HttpError(403, "Only its author can edit a comment.");
          if (comment.body === text) return thread;
          const next = editComment(thread, commentId, { body: text, at: new Date().toISOString(), known, agents: settings.config.agents, allow: role.agent });
          await svc.writeThread(next, [], commitMessages.edit(n), userAuthor(user));
          return next;
        });
        kickAgent(updated, settings, ctx);
        return json(updated);
      }

      if (commentsPart && commentId && method === "DELETE") {
        if (!/^c[0-9]{1,6}$/.test(commentId)) return fail(404, "Not found.");
        const result = await svc.withScope(scope, async () => {
          const thread = await svc.thread(scope, n);
          const comment = thread.comments.find((c) => c.id === commentId);
          if (!comment) throw new HttpError(404, "That reply is already gone.");
          if (comment.author !== user.handle && !isAdmin) throw new HttpError(403, "Only its author or an admin can delete a comment.");
          const next = deleteComment(thread, commentId);
          if (next === null) {
            await svc.removeThread(thread, commitMessages.deleteThread(n), userAuthor(user));
            return { deleted: true as const };
          }
          const gone = (comment.attachments ?? []).map((name) => ({ name, bytes: null }));
          await svc.writeThread(next, gone, commitMessages.deleteReply(n), userAuthor(user));
          return { deleted: false as const, thread: next };
        });
        return result.deleted ? json({ ok: true, deleted: true }) : json(result.thread);
      }

      if (!commentsPart && method === "PATCH") {
        const body = await readBody(req);
        const updated = await svc.withScope(scope, async () => {
          const thread = await svc.thread(scope, n);
          let next = thread;
          let message: string | null = null;
          if (typeof body.resolved === "boolean" && body.resolved !== !!thread.resolved) {
            next = setResolved(next, body.resolved, user.handle, new Date().toISOString());
            message = body.resolved ? commitMessages.resolve(n) : commitMessages.reopen(n);
          }
          // Stop the agent's request: whoever may ask it may stop it.
          if (body.agent === "stop") {
            if (role.agent === "none") throw new HttpError(403, "Your role can’t ask or stop an agent.");
            const stopped = agentStop(next, user.handle, new Date().toISOString());
            if (stopped) {
              next = stopped;
              message ??= commitMessages.stop(n, settings.config.agents.find((a) => a.id === stopped.agent?.id)?.name ?? "the agent");
            }
          }
          if (body.tags !== undefined) {
            if (!Array.isArray(body.tags) || body.tags.length > 20) throw new HttpError(400, "`tags` must be a list of at most 20 names.");
            const names = body.tags.map((t) => (typeof t === "string" ? normalizeTag(t) : null)).filter((t): t is string => t !== null);
            const tagged = setTags(next, names, user.handle);
            if (JSON.stringify(tagged.tags) !== JSON.stringify(next.tags)) {
              next = tagged;
              message ??= commitMessages.tag(n);
            }
          }
          if (message !== null) await svc.writeThread(next, [], message, userAuthor(user));
          return next;
        });
        return json(updated);
      }

      if (!commentsPart && method === "DELETE") {
        await svc.withScope(scope, async () => {
          const thread = await svc.thread(scope, n);
          if (threadAuthor(thread) !== user.handle && !isAdmin) throw new HttpError(403, "Only its author or an admin can delete a thread.");
          await svc.removeThread(thread, commitMessages.deleteThread(n), userAuthor(user));
        });
        return json({ ok: true });
      }
      return fail(405, "Method not allowed.");
    }

    const fileRoute = /^\/api\/files\/([^/]+)\/([^/]+)$/.exec(sub);
    if (fileRoute && method === "GET") {
      const scope = scopeParam(decodeURIComponent(fileRoute[1]!));
      const name = decodeURIComponent(fileRoute[2]!);
      const type = FILE_NAME.test(name) ? fileType(name) : null;
      if (!type) return fail(404, "Not found.");
      const bytes = await svc.readFile(scope, name);
      if (!bytes) return fail(404, "Not found.");
      // Pictures, PDFs, plain text, video and audio open in the browser;
      // everything else downloads, under the name it was attached as.
      // Nothing a file holds runs as this origin: text is plain, the rest
      // sandboxed. Video and audio answer a byte range, which
      // Safari asks for before it plays anything.
      const media = type.kind === "video" || type.kind === "audio";
      const inline = url.searchParams.get("download") === null && (type.kind === "image" || type.kind === "pdf" || type.kind === "text" || media);
      const label = fileLabel(name);
      const range = media ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "") : null;
      let body: Uint8Array = bytes;
      let partial: string | null = null;
      if (range && (range[1] || range[2])) {
        const size = bytes.length;
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
        if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}`, ...SECURITY_HEADERS } });
        body = bytes.subarray(start, end + 1);
        partial = `bytes ${start}-${end}/${size}`;
      }
      return new Response(body as BodyInit, {
        status: partial ? 206 : 200,
        headers: {
          "Content-Type": type.kind === "text" ? "text/plain; charset=utf-8" : type.type,
          "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${label}"`,
          ...(media ? { "Accept-Ranges": "bytes" } : {}),
          ...(partial ? { "Content-Range": partial } : {}),
          "Cache-Control": "private, max-age=31536000, immutable",
          ...(type.kind === "pdf" ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'" }),
          ...SECURITY_HEADERS,
        },
      });
    }

    if (sub === "/api/releases" && method === "GET") {
      return json({ active: (await activeScope()).scope, releases: await svc.releases() });
    }
    if (sub === "/api/releases" && method === "POST") {
      if (!role.edit) return fail(403, "Your role can comment, but not start releases.");
      const body = await readBody(req);
      const release = await svc.createRelease(typeof body.name === "string" ? body.name : "", user);
      // Its proposed change opens after the answer: GitHub needs a commit
      // on the branch first, and nobody needs to wait for it.
      background(() => svc.propose(release, user), ctx);
      background(() => fireDraft(svc, "draft-created", { slug: release.slug, name: release.name }, ctx), ctx);
      return json(release, 201, releaseCookie(release.slug));
    }
    // Undo a published release, or roll the site back to before it:
    // a new release whose draft takes it back off, reviewed and published
    // like any other — so starting one only needs a role that starts releases.
    const undoRoute = /^\/api\/releases\/([^/]+)\/undo$/.exec(sub);
    if (undoRoute && method === "POST") {
      if (!role.edit) return fail(403, "Your role can comment, but not start releases.");
      const body = await readBody(req);
      const release = await svc.undo(scopeParam(decodeURIComponent(undoRoute[1]!)), body.before === true, user);
      background(() => svc.propose(release, user), ctx);
      return json(release, 201, releaseCookie(release.slug));
    }
    // Delete a release: who started it, or anyone who publishes.
    const releaseOne = /^\/api\/releases\/([^/]+)$/.exec(sub);
    if (releaseOne && method === "DELETE") {
      const slug = scopeParam(decodeURIComponent(releaseOne[1]!));
      const release = slug === "main" ? null : await svc.readRelease(slug);
      if (release && !role.publish && !(role.edit && release.createdBy === user.handle)) return fail(403, `Only whoever started “${release.name}”, or someone who publishes, can delete it.`);
      const deleted = await svc.deleteRelease(slug, user);
      r.corpus?.refresh();
      site.invalidate();
      const now = chosen === slug ? "main" : (await activeScope()).scope;
      return json({ release: deleted, active: now }, 200, chosen === slug ? releaseCookie("main") : {});
    }
    // The release view (contracts §7): its changes in plain language, the
    // conversation, and the corpus check a publish has to pass.
    const releaseRoute = /^\/api\/releases\/([^/]+)\/(changes|summary|publish|update|discard|move|pages)$/.exec(sub);
    if (releaseRoute) {
      const slug = scopeParam(decodeURIComponent(releaseRoute[1]!));
      const release = await svc.readRelease(slug);
      if (!release || release.deleted || (await svc.branchFor(slug)) === null) return fail(404, slug === "main" ? "General updates go live as they're made here: they have no release to review." : `There is no release “${slug}”.`);
      if (slug === "main") await svc.workBranch("main");
      const check = async (): Promise<CorpusCheck | null> => (r.corpus ? checkCorpus(svc.store, release.branch, r.corpus) : null);
      if (releaseRoute[2] === "changes" && method === "GET") {
        const threadParam = url.searchParams.get("thread");
        const thread = threadParam === null ? undefined : threadNumber(threadParam);
        // The whole report, unchanged since the browser read it: nothing to recompute.
        const reportVersion = thread === undefined && url.searchParams.get("pages") !== "1" ? await svc.reportVersion(release) : null;
        const etag = reportVersion === null ? null : `W/"${reportVersion.replace(/[^A-Za-z0-9:._/-]/g, "")}"`;
        if (etag !== null && req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
        const base = await svc.baseOf(release);
        // Content changes name their entries by title and page; the index
        // that knows them reads every page and the whole corpus, so it is
        // built only when the release changed the corpus.
        const corpusPath = r.corpus?.repoPath ?? null;
        const touchesCorpus = corpusPath !== null && (await svc.store.changes(base, release.branch)).some((f) => corpusPath === "" || f.path.startsWith(`${corpusPath}/`));
        const items = touchesCorpus ? (buildIndex(await site.pages(siteOrigin(), await seeds()), (await r.corpus!.on(svc.store, release.branch)).data).corpus?.items ?? []) : [];
        const byId = new Map(items.map((i) => [i.id, i]));
        const changes = await releaseChanges({
          store: svc.store,
          release,
          base,
          outboardRoot: svc.root,
          corpusPath: r.corpus?.repoPath ?? null,
          ...(options.pagesDir !== undefined ? { pagesDir: options.pagesDir } : {}),
          pageOf: (id) => byId.get(id)?.path,
          titleOf: (id) => byId.get(id)?.title,
          ...(thread !== undefined ? { thread } : {}),
        });
        if (thread !== undefined) return json(changes);
        // The pages a release changed, for the Pages panel's Draft tab: a page
        // added, edited or removed, by its path; changes no one page shows
        // (styles, components, claims) counted apart, as site-wide.
        if (url.searchParams.get("pages") === "1") {
          const pages = new Map<string, "added" | "modified" | "deleted">();
          let sitewide = 0;
          // A changed claim changes every page that shows it: its stats, its quotes, its sentences.
          const claimPages = r.corpus && changes.content.some((c) => c.kind === "claims") ? await pagesCiting(r.corpus, svc.store, base, release.branch, byId) : null;
          for (const c of [...changes.content, ...changes.code]) {
            if ("kind" in c && c.kind === "claims" && claimPages && (claimPages.paths.length > 0 || claimPages.sitewide)) continue;
            if (!c.path) {
              sitewide++;
              continue;
            }
            const was = pages.get(c.path);
            pages.set(c.path, was === "added" || c.status === "added" ? "added" : was === "deleted" || c.status === "deleted" ? "deleted" : "modified");
          }
          for (const path of claimPages?.paths ?? []) if (!pages.has(path)) pages.set(path, "modified");
          if (claimPages?.sitewide) sitewide++;
          return json({ pages: await svc.pagesInRelease(slug, pages, basePath), sitewide });
        }
        // The release's proposed change, opened after its first commit;
        // what the live site changed since the release left it.
        // General updates count as their chat does: what's live already isn't in draft,
        // asked for a bounded time as the session asks — the report never waits on the count.
        const [{ threads }, checked, proposal, ahead, draftSince] = await Promise.all([svc.threads(slug), check(), changes.release.pr ? null : (svc.store.proposals?.find(release.branch).catch(() => null) ?? null), svc.liveAhead(release), slug === "main" ? waitAtMost(svc.draftSince(), DRAFT_SINCE_MS).then((r) => r?.value).catch(() => undefined) : undefined]);
        // Reviewing a release checks how its entries are written: findings go to its inbox, and hold nothing up.
        background(async () => void (await fileFormatting(r, settings, slug)), ctx);
        const pr = changes.release.pr ?? (proposal?.state === "open" ? proposal.url : null);
        // A proposed change opens off the commit's path: until one is seen, the next read looks again.
        const cacheable = etag !== null && (pr !== null || !svc.store.proposals);
        return json({ ...changes, release: { ...changes.release, pr }, conversation: conversationOf(threads, slug === "main" ? { ...release, ...(draftSince !== undefined ? { draftSince } : {}) } : null), check: checked, live: { files: ahead.length } }, 200, cacheable ? { ETag: etag, "Cache-Control": "no-cache" } : { "Cache-Control": "no-store" });
      }
      // The release in a few sentences, written when someone asks: from the
      // list of changes the view shows, by the writer's quick model. Nothing is saved.
      if (releaseRoute[2] === "summary" && method === "POST") {
        if (!role.edit && !role.publish) return fail(403, "Your role can’t ask for a release’s summary.");
        if (!summarizer) return fail(503, `A summary needs the writer: ${needs("writer")}.`);
        const now = Date.now();
        const recent = (summaryLog.get(user.handle) ?? []).filter((t) => now - t < 60_000);
        if (recent.length >= 6) return fail(429, "That’s a lot of summaries at once. Wait a minute, then try again.");
        recent.push(now);
        summaryLog.set(user.handle, recent);
        prune(summaryLog, now, 60_000);
        const changes = await releaseChanges({ store: svc.store, release, base: await svc.baseOf(release), outboardRoot: svc.root, corpusPath: r.corpus?.repoPath ?? null, ...(options.pagesDir !== undefined ? { pagesDir: options.pagesDir } : {}) });
        if (changes.content.length + changes.code.length === 0) return fail(409, "Nothing has changed in this release yet.");
        const agent = defaultAgent(settings.config.agents);
        const model = agent?.quickModel && agent.quickModel !== "off" ? agent.quickModel : undefined;
        try {
          const summary = await summarizer({ name: release.name, digest: releaseDigest(changes), ...(model ? { model } : {}) });
          if (!summary) return fail(502, "No summary came back. Try again.");
          return json({ summary }, 200, { "Cache-Control": "no-store" });
        } catch (e) {
          return fail(502, e instanceof Error && e.name === "WriterDeclined" ? "The writer declined to summarize this release." : "Couldn’t write a summary just now. Try again.");
        }
      }
      // Bring In Live Changes: the live site merged into the release.
      if (releaseRoute[2] === "update" && method === "POST") {
        if (!role.edit) return fail(403, "Your role can’t change a release. Ask someone who edits to bring in the live site’s changes.");
        const brought = await svc.bringLive(slug, userAuthor(user));
        r.corpus?.refresh();
        site.invalidate();
        return json(brought);
      }
      // Discard a change, or all of them: the files put back as the live site had them.
      if (releaseRoute[2] === "discard" && method === "POST") {
        if (!role.edit) return fail(403, "Your role can’t change a release. Ask someone who edits to discard changes.");
        const body = await readBody(req);
        const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : null;
        if (files !== null && files.length === 0) return fail(400, "Name the change to discard.");
        // One change inside an entry: its file and its part, as the report names them.
        if (typeof body.part === "string" && files?.length !== 1) return fail(400, "Name the one file the change is in.");
        const discarded = typeof body.part === "string" ? await svc.discardPart(slug, files![0]!, body.part, userAuthor(user)) : await svc.discard(slug, files, userAuthor(user));
        r.corpus?.refresh();
        site.invalidate();
        return json(discarded);
      }
      // Move a change into another release: committed there, put back here.
      if (releaseRoute[2] === "move" && method === "POST") {
        if (!role.edit) return fail(403, "Your role can’t change a release. Ask someone who edits to move changes.");
        const body = await readBody(req);
        const files = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === "string") : [];
        if (files.length === 0 || typeof body.to !== "string") return fail(400, "Name the change to move and the release to move it to.");
        const moved = await svc.move(slug, files, scopeParam(body.to), userAuthor(user));
        r.corpus?.refresh();
        site.invalidate();
        return json(moved);
      }
      // Add pages to the release by hand, or take them out.
      if (releaseRoute[2] === "pages" && method === "POST") {
        if (!role.edit) return fail(403, "Your role can’t change a release. Ask someone who edits to add pages to it.");
        const body = await readBody(req);
        const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).filter((p): p is string => typeof p === "string" && p !== basePath && !p.startsWith(`${basePath}/`));
        const kept = await svc.keepPages(slug, { add: list(body.add), remove: list(body.remove), ...(Array.isArray(body.order) ? { order: list(body.order) } : {}) }, userAuthor(user));
        return json({ pages: kept.pages, added: kept.added, removed: kept.removed });
      }
      if (releaseRoute[2] === "publish" && method === "POST") {
        if (!role.publish) return fail(403, "Your role can’t publish. Ask someone who can to review the release and publish it.");
        const run = async (onStep: (step: PublishStep) => void): Promise<{ status: number; body: Record<string, unknown> }> => {
          onStep("check");
          const result = await check();
          if (result && result.errors > 0) return { status: 409, body: { error: `The content check found ${result.errors} problem${result.errors === 1 ? "" : "s"} to fix before “${release.name}” can publish.`, check: result } };
          const published = await svc.publish(slug, user, onStep);
          r.corpus?.refresh();
          site.invalidate();
          background(() => fireDraft(svc, "draft-published", { slug, name: release.name }, ctx), ctx);
          const now = chosen === slug ? "main" : (await activeScope()).scope;
          return { status: 200, body: { ...published, active: now } };
        };
        // Asked for as it goes: a line of JSON per step, then the
        // answer — the same body, under `done`, or the error. Held in one
        // request, so it needs nothing shared between them. A published
        // release in the cookie reads as general feedback, so none is set.
        if ((req.headers.get("accept") ?? "").includes("application/x-ndjson")) {
          const encoder = new TextEncoder();
          const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
          const writer = writable.getWriter();
          const line = (value: unknown) => writer.write(encoder.encode(`${JSON.stringify(value)}\n`)).catch(() => undefined);
          const work = (async () => {
            try {
              const out = await run((step) => void line({ step }));
              await line(out.status === 200 ? { done: out.body } : { status: out.status, ...out.body });
            } catch (error) {
              const status = error instanceof HttpError ? error.status : 500;
              if (status === 500) console.error("[outboard] publish failed:", error);
              await line({ status, error: error instanceof HttpError ? error.message : "Couldn’t publish. Nothing changed on the live site." });
            } finally {
              await writer.close().catch(() => undefined);
            }
          })();
          ctx?.waitUntil?.(work);
          return new Response(readable, { status: 200, headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS } });
        }
        const out = await run(() => {});
        return json(out.body, out.status, out.status === 200 && chosen === slug ? releaseCookie("main") : {});
      }
      return fail(405, "Method not allowed.");
    }
    // QA (contracts §7): check this page, or every page the release
    // changed, and file each finding as a comment from the default agent.
    if (sub === "/api/qa" && method === "POST") {
      if (role.agent === "none") return fail(403, "Your role can comment, but not run QA.");
      const body = await readBody(req);
      const active = await activeScope();
      return json(await runQa(r, settings, { scope: active.scope, release: active.release, target: body.release === true ? "release" : { path: typeof body.path === "string" ? body.path : "" }, agent: defaultAgent(settings.config.agents)!, origin: siteOrigin() }));
    }

    const activate = /^\/api\/releases\/([^/]+)\/activate$/.exec(sub);
    if (activate && method === "POST") {
      const scope = scopeParam(decodeURIComponent(activate[1]!));
      await svc.switchScope(scope);
      // On a hosted site a release lives on its preview: go there, signed in.
      // The answer is the preview's own sign-in link, so the browser makes
      // one hop instead of two and the preview isn't looked up twice.
      const body = await readBody(req);
      const path = safeNext(typeof body.path === "string" ? body.path : "/");
      const target = await elsewhere(svc.store, await svc.rendersOn(scope), siteUrl, url.origin);
      const token = target ? await r.signer.sign({ typ: "handoff", email: user.email, next: path, aud: target, scope, from: url.origin, exp: Date.now() + HANDOFF_TTL_MS }) : null;
      // Here already (a local checkout): the page may not be in the release switched to.
      const go = target && token ? `${target}${basePath}/auth/callback?token=${encodeURIComponent(token)}` : !target && (await gone(forwarded ? url.origin : (options.localUrl ?? url.origin), path)) ? "/" : null;
      return json({ active: scope, go }, 200, releaseCookie(scope));
    }

    // Presence: a heartbeat in, everyone present out. Never committed.
    if (sub === "/api/presence" && method === "POST") {
      const body = await readBody(req);
      const tab = typeof body.tab === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(body.tab) ? body.tab : null;
      if (!tab) return fail(400, "A presence beat needs its tab id.");
      if (body.leaving === true) presence.leave(user.handle, tab);
      else {
        const page = typeof body.page === "string" && body.page.startsWith("/") ? body.page.slice(0, 300) : "/";
        const title = typeof body.title === "string" ? body.title.slice(0, 200) : undefined;
        const scope = typeof body.scope === "string" && /^[a-z0-9-]{1,80}$/.test(body.scope) ? body.scope : "main";
        const state = body.state === "commenting" || body.state === "editing" ? body.state : "viewing";
        // Where they type: short, opaque strings the overlay looks up on the page.
        const at = (body.at ?? null) as Record<string, unknown> | null;
        const part = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 300 ? v : undefined);
        const where = at && typeof at === "object" ? { field: part(at.field), src: part(at.src), entry: part(at.entry) } : null;
        const kept = where ? Object.fromEntries(Object.entries(where).filter(([, v]) => v !== undefined)) : {};
        presence.beat({ handle: user.handle, name: user.name }, { tab, page, ...(title ? { title } : {}), scope, state, ...(Object.keys(kept).length ? { at: kept } : {}) });
      }
      return json({ people: presence.list() });
    }

    // Pages under the names their settings files give them, where a built page's head doesn't.
    const named = async (reading: Promise<SitePage[]>): Promise<SitePage[]> => {
      const [pages, labels] = await Promise.all([reading, svc.workBranch((await activeScope()).scope).then((branch) => fileLabels(svc.store, branch, svc.root)).catch(() => new Map<string, string>())]);
      return labels.size === 0 ? pages : pages.map((p) => (labels.has(p.path) ? { ...p, label: labels.get(p.path)! } : p));
    };
    // Search and the navigator (contracts §6).
    if (sub === "/api/index" && method === "GET") {
      // The arrangement rides with the index: opening Content is one request.
      const [pages, structure, settings] = await Promise.all([named(site.pages(siteOrigin(), await seeds())), svc.structure(), svc.settings()]);
      const data = (await activeCorpus())?.data ?? null;
      return json({ ...(await withOwn(buildIndex(pages, data, settings.config.ui?.content?.gated), data)), structure }, 200, { "Cache-Control": "no-store" });
    }
    if (sub === "/api/structure" && method === "PUT") {
      if (!role.edit) return fail(403, "Your role can’t arrange Content. Ask someone who edits.");
      const body = await readBody(req, MAX_COMMENT_BYTES);
      const ops = Array.isArray(body.ops) ? body.ops : null;
      if (!ops || ops.length === 0 || ops.length > 50) return fail(400, "`ops` lists one to 50 changes.");
      for (const op of ops) {
        const why = checkOp(op);
        if (why) return fail(400, why);
      }
      return json({ structure: await svc.arrange(ops as StructureOp[], userAuthor(user)) });
    }
    if (sub === "/api/search" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").slice(0, 200);
      const pages = await named(site.pages(siteOrigin(), await seeds()));
      const data = (await activeCorpus())?.data ?? null;
      const hits = searchContent(q, pages, data);
      if (own.any) {
        const taken = new Set(data?.collections() ?? []);
        const mine = (await own.search(svc.store, await svc.workBranch((await activeScope()).scope), q)).filter((h) => !taken.has(h.id.slice(0, h.id.indexOf("/"))));
        if (mine.length) return json({ q, hits: [...hits, ...mine].sort((a, b) => b.count - a.count).slice(0, 40) }, 200, { "Cache-Control": "no-store" });
      }
      return json({ q, hits }, 200, { "Cache-Control": "no-store" });
    }

    // The release's content since the page's build: what every
    // signed-in viewer shows in place until the build has it.
    if (sub === "/api/live" && method === "GET") {
      const from = url.searchParams.get("from") ?? "";
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(from) || from.includes("..")) return fail(400, "`from` must be the build's commit.");
      const corpus = r.corpus;
      if (!corpus) return json({ version: null, entries: [], code: false }, 200, { "Cache-Control": "no-store" });
      const branch = await svc.workBranch((await activeScope()).scope);
      let live;
      try {
        live = await liveChanges(svc.store, corpus, branch, from);
      } catch {
        // A commit the store can't compare (a build from another history): nothing to show over it.
        return fail(404, "That build isn’t on this release’s history.");
      }
      const etag = `W/"${`${from}:${live.version ?? "none"}`.replace(/[^A-Za-z0-9:._/-]/g, "")}"`;
      if (live.version !== null && req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
      return json(live, 200, live.version !== null ? { ETag: etag, "Cache-Control": "no-cache" } : { "Cache-Control": "no-store" });
    }

    // Content (contracts §6): an entry in the fallback editor, a save, and
    // Edit mode's one-field write — each a commit as the person on the
    // active draft. Commenters read; everyone else may edit.
    // An entry of the site's own Markdown: the same editor, the file where the site keeps it.
    // A page's settings: its head's four, and its settings file's (page-settings.ts).
    const siteFile = (file: string) => !file.split("/").some((p) => p === ".." || p === "" || p.startsWith(".") || p === "node_modules") && !keptPath(svc.root, file);
    const pageCtx = async (branch: string, at: string): Promise<PageSettingsContext> => {
      const built = (await site.pages(siteOrigin(), await seeds())).find((p) => p.path === at);
      return { store: svc.store, branch, root: svc.root, ...(options.pagesDir !== undefined ? { pagesDir: options.pagesDir } : {}), ...(built ? { built } : {}), editable: siteFile };
    };
    if ((sub === "/api/entries" && (method === "GET" || method === "PUT") && pageOfId(url.searchParams.get("id") ?? "") !== null) || (sub === "/api/page-image" && method === "POST")) {
      const branch = await svc.workBranch((await activeScope()).scope);
      const editable = siteFile;
      if (sub === "/api/page-image") {
        if (!role.edit) return fail(403, "Your role can comment but not edit content.");
        const body = await readBody(req, MAX_COMMENT_BYTES);
        const { page: at, type, data } = body as { page?: unknown; type?: unknown; data?: unknown };
        if (typeof at !== "string" || !at.startsWith("/") || typeof type !== "string" || typeof data !== "string") return fail(400, "Send { page, type, data }.");
        const bytes = new Uint8Array(Buffer.from(data.replace(/\s+/g, ""), "base64"));
        if (bytes.length === 0) return fail(400, "That file is empty.");
        if (bytes.length > MAX_FILE_BYTES) return fail(413, `Pictures can be up to ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
        const ext = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" } as Record<string, string>)[type];
        if (!ext || sniffPicture(bytes) !== type) return fail(415, "A share picture is a PNG, JPEG, WebP or GIF.");
        // Where the site serves files from as they are: its pages' folder, or its framework's `public/`.
        const dir = options.pagesDir !== undefined ? options.pagesDir.replace(/^\.?\/+|\/+$/g, "").replace(/^\.$/, "") : (await svc.store.tree(branch, "public")).length > 0 ? "public" : null;
        if (dir === null) return fail(422, "Outboard can’t tell where this site keeps its pictures. Type the picture’s address, or ask an agent to add it.");
        const name = `${settingsName(at) ?? "page"}`.replace(/\//g, "-");
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
        const address = `/images/${name}-share-${digest}.${ext}`;
        const file = `${dir ? `${dir}/` : ""}${address.slice(1)}`;
        if (!editable(file)) return fail(422, "Outboard can’t add a picture there.");
        if ((await svc.store.read(branch, file)) === null) await svc.store.commit(branch, [{ path: file, content: bytes }], `Add ${file}`, userAuthor(user));
        return json({ url: address }, 201);
      }
      const at = pageOfId(url.searchParams.get("id") ?? "")!;
      const ctx = await pageCtx(branch, at);
      if (method === "GET") {
        const entry = await pageSettings.view(ctx, at);
        return json(entry.readOnly || role.edit ? entry : { ...entry, readOnly: "Your role can comment but not edit content." }, 200, { "Cache-Control": "no-store" });
      }
      if (!role.edit) return fail(403, "Your role can comment but not edit content.");
      const body = await readBody(req, MAX_JSON_BYTES);
      const doc = body.doc as { kind?: unknown; fields?: unknown } | null;
      if (typeof body.version !== "string" || typeof doc !== "object" || doc === null || doc.kind !== "json" || !Array.isArray(doc.fields)) return fail(400, "Send { version, doc }.");
      const change = await pageSettings.edit(ctx, at, body.version, doc.fields as EntryField[]);
      if (change.changes.length > 0) {
        try {
          await svc.store.commit(branch, change.changes, change.message, userAuthor(user));
        } catch (error) {
          if (error instanceof StoreChangedError) return fail(409, SAVED_SINCE);
          throw error;
        }
        site.invalidate();
      }
      const entry = await pageSettings.view(ctx, at);
      return json(change.asks.length > 0 ? { ...entry, ask: askText(at, change.asks, svc.root) } : entry);
    }
    if (sub === "/api/entries" && (method === "GET" || method === "PUT")) {
      const id = url.searchParams.get("id") ?? "";
      const mine = own.of(id);
      if (mine && !(await activeCorpus())?.data.collections().includes(mine.name)) {
        const branch = await svc.workBranch((await activeScope()).scope);
        // An entry a page shows opens with that page's settings first (one editor).
        const paged = async (entry: EntryView): Promise<EntryView> => {
          if (!entry.path) return entry;
          const settings = await pageSettings.view(await pageCtx(branch, entry.path), entry.path).catch(() => null);
          return settings ? withPageFields(entry, settings) : entry;
        };
        if (method === "GET") {
          const entry = await paged(await own.view(svc.store, branch, id));
          return json(entry.readOnly || role.edit ? entry : { ...entry, readOnly: "Your role can comment but not edit content." }, 200, { "Cache-Control": "no-store" });
        }
        if (!role.edit) return fail(403, "Your role can comment but not edit content.");
        const body = await readBody(req, MAX_JSON_BYTES);
        if (typeof body.version !== "string" || typeof body.doc !== "object" || body.doc === null) return fail(400, "Send { version, doc }.");
        const sent = body.doc as { fields?: unknown };
        const parts = Array.isArray(sent.fields) ? splitPageFields(sent.fields as EntryField[]) : null;
        const [version, pageVersion] = parts && parts.page.length > 0 ? body.version.split(".") : [body.version, undefined];
        const change = await own.edit(svc.store, branch, id, version!, (parts ? { ...sent, fields: parts.own } : sent) as never);
        // A save of the page's settings alone leaves the entry's file as it is.
        const was = await svc.store.read(branch, change.file);
        const files: StoreChange[] = was && new TextDecoder().decode(was) === change.text ? [] : [{ path: change.file, content: new TextEncoder().encode(change.text) }];
        let ask: string | undefined;
        const at = parts && pageVersion ? (await own.view(svc.store, branch, id)).path : undefined;
        if (at) {
          const settings = await pageSettings.edit(await pageCtx(branch, at), at, pageVersion!, parts!.page);
          files.push(...settings.changes);
          if (settings.asks.length > 0) ask = askText(at, settings.asks, svc.root);
        }
        if (files.length > 0) await svc.store.commit(branch, files, change.message, userAuthor(user));
        own.refresh();
        site.invalidate();
        const entry = await paged(await own.view(svc.store, branch, id));
        return json(ask ? { ...entry, ask } : entry);
      }
    }
    if (sub === "/api/entries" || sub === "/api/fields" || sub === "/api/assets" || sub === "/api/moves") {
      const corpus = r.corpus;
      if (!corpus) return fail(404, "This site has no corpus to edit. Comment on the page and mention @Claude instead.");
      const outside = corpus.repoPath === null ? "This corpus is outside the repository, so Outboard can’t commit changes to it." : null;
      const branch = await svc.workBranch((await activeScope()).scope);
      if (sub === "/api/entries" && method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        // Only an entry can be shown at a path, so a claim or an asset never
        // waits on the site's crawl; an entry reads both at once.
        const shownAt = !id.startsWith("claim.") && !id.startsWith("asset.");
        const [view, pages] = await Promise.all([corpus.on(svc.store, branch), shownAt ? seeds().then((s) => site.pages(siteOrigin(), s)) : null]);
        const item = pages ? buildIndex(pages, view.data).corpus?.items.find((i) => i.id === id) : undefined;
        const readOnly = outside ?? (role.edit ? null : "Your role can comment but not edit content.");
        const entry = entryView(view, id, item?.path);
        return json(readOnly ? { ...entry, readOnly } : entry, 200, { "Cache-Control": "no-store" });
      }
      // A few plain fields as written: what a button on the page links to and its style, for its bar in Edit mode.
      if (sub === "/api/fields" && method === "GET") {
        const id = url.searchParams.get("entry") ?? "";
        const paths = url.searchParams.getAll("path").slice(0, 8);
        return json({ values: fieldValues(await corpus.on(svc.store, branch), id, paths) }, 200, { "Cache-Control": "no-store" });
      }
      // What Edit mode can reorder on a page: its lists of blocks, in order, and which are groups.
      if (sub === "/api/moves" && method === "GET") {
        const id = url.searchParams.get("entry") ?? "";
        return json(entryOrders(await corpus.on(svc.store, branch), id), 200, { "Cache-Control": "no-store" });
      }
      if (!role.edit) return fail(403, "Your role can comment but not edit content.");
      if (outside) return fail(409, outside);
      const body = await readBody(req, sub === "/api/assets" ? MAX_COMMENT_BYTES : MAX_JSON_BYTES);
      // Each write starts from the file as the release's branch holds it, and
      // lands there as one commit by the person.
      const write = async (change: { file: string; text: string; message: string; also?: { file: string; text: string }[] }, was?: Uint8Array) => {
        const files: StoreChange[] = [change, ...(change.also ?? [])].map((c, i) => ({ path: `${corpus.repoPath}/${c.file}`.replace(/^\/+/, ""), content: new TextEncoder().encode(c.text), ...(i === 0 && was ? { was } : {}) }));
        await svc.store.commit(branch, files, change.message, userAuthor(user));
        corpus.refresh();
        site.invalidate();
      };
      if (sub === "/api/entries" && method === "PUT") {
        const id = url.searchParams.get("id") ?? "";
        if (typeof body.version !== "string" || typeof body.doc !== "object" || body.doc === null) return fail(400, "Send { version, doc }.");
        const change = applyEdit(await corpus.on(svc.store, branch), id, body.version, body.doc as never);
        // Only over the version the person opened: a save that landed in the same moment gets the 409 its merge starts from.
        const path = `${corpus.repoPath}/${change.file}`.replace(/^\/+/, "");
        const held = await svc.store.read(branch, path);
        // (Where the corpus is read from somewhere the store isn't, there is nothing to hold it to.)
        const same = held !== null && versionOf(new TextDecoder().decode(held)) === body.version;
        try {
          await write(change, same ? held : undefined);
        } catch (error) {
          if (error instanceof StoreChangedError) return fail(409, SAVED_SINCE);
          throw error;
        }
        return json(entryView(await corpus.on(svc.store, branch), id));
      }
      // A picture replaced, or a new one added: the file and the record, one commit.
      if (sub === "/api/assets" && (method === "PUT" || method === "POST")) {
        const id = url.searchParams.get("id") ?? "";
        const { version, type, data, width, height, alt, hint } = body as { version?: unknown; type?: unknown; data?: unknown; width?: unknown; height?: unknown; alt?: unknown; hint?: unknown };
        if (typeof type !== "string" || typeof data !== "string" || (method === "PUT" && (!id || typeof version !== "string"))) return fail(400, method === "PUT" ? "Send { version, type, data }." : "Send { type, data, alt?, hint? }.");
        const bytes = new Uint8Array(Buffer.from(data.replace(/\s+/g, ""), "base64"));
        if (bytes.length === 0) return fail(400, "That file is empty.");
        if (bytes.length > MAX_FILE_BYTES) return fail(413, `Pictures can be up to ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
        const sniffed = sniffPicture(bytes) ?? (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(new TextDecoder().decode(bytes.slice(0, 2048))) ? "image/svg+xml" : null);
        if (sniffed !== type) return fail(415, "That file isn’t the picture its name says.");
        const size = typeof width === "number" && typeof height === "number" ? { width, height } : {};
        if (method === "POST") {
          const added = addAsset(await corpus.on(svc.store, branch), { type, bytes, ...size, alt: typeof alt === "string" ? alt : "", hint: typeof hint === "string" ? hint : "upload" });
          await svc.store.commit(branch, added.files.map((f) => ({ path: `${corpus.repoPath}/${f.file}`.replace(/^\/+/, ""), content: f.content })), added.message, userAuthor(user));
          corpus.refresh();
          site.invalidate();
          return json({ id: added.id }, 201);
        }
        const change = replaceAsset(await corpus.on(svc.store, branch), id, version as string, { type, bytes, ...size });
        await svc.store.commit(branch, change.files.map((f) => ({ path: `${corpus.repoPath}/${f.file}`.replace(/^\/+/, ""), content: f.content })), change.message, userAuthor(user));
        corpus.refresh();
        site.invalidate();
        return json(entryView(await corpus.on(svc.store, branch), id));
      }
      // An item moved in its group: one commit as the person, ids kept.
      if (sub === "/api/moves" && method === "PATCH") {
        const entry = typeof body.entry === "string" ? body.entry : "";
        const id = typeof body.id === "string" ? body.id : "";
        const after = typeof body.after === "string" ? body.after : body.after === null ? null : undefined;
        if (!entry || !id || after === undefined) return fail(400, "Send { entry, id, after }: after is the item it lands after, or null for first.");
        const change = applyMove(await corpus.on(svc.store, branch), entry, id, after);
        await write(change);
        return json({ ok: true, order: change.order, version: versionOf(change.text) });
      }
      if (sub === "/api/fields" && method === "PATCH" && Array.isArray(body.runs)) {
        const entry = typeof body.entry === "string" ? body.entry : "";
        const path = typeof body.path === "string" ? body.path : "";
        if (!entry || !path || !Array.isArray(body.shown)) return fail(400, "Send { entry, path, shown, runs }.");
        const runs = (list: unknown[]) => list.map((r) => {
          const { text, marks, href } = (r ?? {}) as { text?: unknown; marks?: unknown; href?: unknown };
          if (typeof text !== "string") throw new HttpError(400, "Each run is { text, marks?, href? }.");
          return { text, ...(Array.isArray(marks) ? { marks: marks.filter((m): m is "strong" | "em" => m === "strong" || m === "em") } : {}), ...(typeof href === "string" && href ? { href } : {}) };
        });
        const next = runs(body.runs);
        if (next.reduce((n, r) => n + r.text.length, 0) > 20_000) return fail(413, "That text is too long for one field.");
        const change = applyFieldRuns(await corpus.on(svc.store, branch), entry, path, runs(body.shown), next);
        await write(change);
        return json({ ok: true, version: versionOf(change.text) });
      }
      if (sub === "/api/fields" && method === "PATCH" && Array.isArray(body.fields)) {
        // A button's label, link and style together: one commit.
        const entry = typeof body.entry === "string" ? body.entry : "";
        const fields = (body.fields as unknown[]).map((f) => {
          const { path, value } = (f ?? {}) as { path?: unknown; value?: unknown };
          if (typeof path !== "string" || !path || typeof value !== "string") throw new HttpError(400, "Each field is { path, value }.");
          if (value.length > 20_000) throw new HttpError(413, "That text is too long for one field.");
          return { path, value };
        });
        if (!entry || !fields.length || fields.length > 8) return fail(400, "Send { entry, fields: [{ path, value }] }.");
        const change = applyFields(await corpus.on(svc.store, branch), entry, fields);
        await write(change);
        return json({ ok: true, version: versionOf(change.text) });
      }
      if (sub === "/api/fields" && method === "PATCH") {
        const entry = typeof body.entry === "string" ? body.entry : "";
        const path = typeof body.path === "string" ? body.path : "";
        const value = typeof body.value === "string" ? body.value : null;
        if (!entry || !path || value === null) return fail(400, "Send { entry, path, value }.");
        if (value.length > 20_000) return fail(413, "That text is too long for one field.");
        const change = applyField(await corpus.on(svc.store, branch), entry, path, value);
        await write(change);
        return json({ ok: true, version: versionOf(change.text) });
      }
      return fail(405, "Method not allowed.");
    }

    // Edit mode on a site without a corpus: its words live in its
    // pages, so a change is to the page's own HTML file — the element at the
    // source position the page was served with, or else the only one in the
    // file showing those words — one commit as the person.
    // Suggested rewrites: other ways to say the words being edited,
    // from the writer's quick model. Nothing is written: a pick lands in the
    // field, and the field's Save commits it as the person.
    if (sub === "/api/rewrites" && method === "POST") {
      if (!role.edit) return fail(403, "Your role can comment but not edit.");
      if (!rewriter) return fail(503, `Suggestions need the writer: ${needs("writer")}.`);
      const now = Date.now();
      const recent = (rewriteLog.get(user.handle) ?? []).filter((t) => now - t < 60_000);
      if (recent.length >= 20) return fail(429, "That’s a lot of suggestions at once. Wait a minute, then try again.");
      recent.push(now);
      rewriteLog.set(user.handle, recent);
      prune(rewriteLog, now, 60_000);
      const body = await readBody(req, 64 * 1024);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const kind: RewriteKind = body.kind === "inline" || body.kind === "label" ? body.kind : "plain";
      if (!text) return fail(400, "Send { text, kind?, ask?, within?, page?, context?, shown? }.");
      if (text.length > MAX_REWRITE_TEXT) return fail(413, "That’s too much text to suggest rewrites for. Edit it in the content editor, or ask @Claude in a comment.");
      const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
      const shown = Array.isArray(body.shown) ? body.shown.filter((x): x is string => typeof x === "string").slice(0, 9).map((x) => x.slice(0, MAX_REWRITE_TEXT)) : [];
      const agent = defaultAgent(settings.config.agents);
      const model = agent?.quickModel && agent.quickModel !== "off" ? agent.quickModel : undefined;
      const ask = str(body.ask, MAX_REWRITE_ASK);
      const page = str(body.page, 300);
      const context = str(body.context, 600);
      const within = str(body.within, MAX_REWRITE_TEXT);
      const instructions = settings.config.prompts?.rewrites;
      const voice = agent?.context?.trim();
      try {
        const got = await rewriter({ text, kind, ...(ask ? { ask } : {}), ...(page ? { page } : {}), ...(context ? { context } : {}), ...(within ? { within } : {}), ...(shown.length ? { shown } : {}), ...(instructions ? { instructions } : {}), ...(voice ? { voice } : {}), ...(model ? { model } : {}) });
        if (got.length === 0) return fail(502, "No suggestions came back. Try again, or ask for something else.");
        return json({ options: got }, 200, { "Cache-Control": "no-store" });
      } catch (e) {
        return fail(502, e instanceof Error && e.name === "WriterDeclined" ? "The writer declined to suggest rewrites for these words." : "Couldn’t get suggestions just now. Try again.");
      }
    }

    if (sub === "/api/text" && method === "PATCH") {
      if (r.corpus) return fail(409, "This site keeps its words in its content: edit the field, not the page’s file.");
      if (!role.edit) return fail(403, "Your role can comment but not edit.");
      const body = await readBody(req);
      const page = typeof body.page === "string" && body.page.startsWith("/") && !body.page.startsWith("//") ? body.page.split(/[?#]/)[0]! : null;
      const before = typeof body.before === "string" ? body.before : "";
      // Words, and a soft return's line break between them: each line collapsed, none empty.
      const after = typeof body.after === "string" ? body.after.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n") : "";
      if (!page || !before.trim()) return fail(400, "Send { page, before, after, src? }.");
      if (!after) return fail(400, "Words can’t be left empty here. Comment on it to ask for it to go.");
      if (after.length > 20_000) return fail(413, "That text is too long for one element.");
      const src = typeof body.src === "string" ? parseSource(body.src) : null;
      // A page's HTML, or a template whose words are hard-coded (Astro, JSX): static mode's "source file and line".
      const editable = (file: string) => /\.(html?|astro|jsx|tsx)$/i.test(file) && !file.split("/").some((p) => p === ".." || p === "" || p.startsWith(".") || p === "node_modules") && !ownPath(svc.root, file);
      const name = page.replace(/^\/+|\/+$/g, "");
      const files = src && editable(src.file) ? [src.file] : htmlFilesOf(page, options.pagesDir);
      const branch = await svc.workBranch((await activeScope()).scope);
      // The tag the page showed the words in: it settles which of two elements with the same words.
      const tag = typeof body.tag === "string" && /^[a-z][a-z0-9-]*$/i.test(body.tag) ? body.tag.toLowerCase() : undefined;
      const templated = (file: string) => ({ astro: !/\.html?$/i.test(file) });
      /** The words changed in one file, or why not. */
      const saveIn = async (file: string): Promise<Response | "missing" | "ambiguous"> => {
        for (let attempt = 0; ; attempt++) {
          const bytes = await svc.store.read(branch, file);
          if (!bytes) return "missing";
          let text: string;
          try {
            // Anything but UTF-8 would be written back damaged, and so would a byte order mark.
            text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          } catch {
            return fail(415, "This page isn’t saved as UTF-8, so Outboard can’t edit it safely. Comment on it and mention @Claude instead.");
          }
          const template = templated(file);
          const found = findText(text, before, src && src.file === file ? src : undefined, template, tag);
          if ("error" in found) return found.error;
          if (found.found.lines === after) return json({ ok: true, file, line: found.found.line });
          try {
            // Only over the file as it was read: a save made meanwhile is read again, never written over.
            await svc.store.commit(branch, [{ path: file, content: new TextEncoder().encode(replaceText(text, found.found, after, template)), was: bytes }], `Edit ${file} · line ${found.found.line}`, userAuthor(user));
          } catch (error) {
            if (error instanceof StoreChangedError && attempt < 3) continue;
            throw error;
          }
          site.invalidate();
          return json({ ok: true, file, line: found.found.line });
        }
      };
      let ambiguous = false;
      const tried = files.filter(editable);
      for (const file of tried) {
        const got = await saveIn(file);
        if (typeof got !== "string") return got;
        if (got === "ambiguous") ambiguous = true;
      }
      // A built page carries no source position (a deployed Astro or Next
      // site), and its words may sit in a component: look through the
      // site's own templates, the page's route file first, and change the
      // words where exactly one element shows them.
      if (!ambiguous) {
        const rest = (await svc.store.tree(branch, "")).filter((f) => /\.(astro|jsx|tsx)$/i.test(f) && editable(f) && !tried.includes(f) && !/(^|\/)(dist|build|out|coverage|vendor|public)\//.test(f) && !/\.(test|spec|stories)\.[a-z]+$/i.test(f));
        const route = (f: string) => isRouteOf(f, name);
        for (const file of rest.filter(route)) {
          const got = await saveIn(file);
          if (typeof got !== "string") return got;
          if (got === "ambiguous") ambiguous = true;
        }
        const others = rest.filter((f) => !route(f)).slice(0, 600);
        if (!ambiguous && others.length > 0) {
          await svc.store.prefetch?.(branch, others);
          // Every element showing the words, by file; the tag narrows several to one.
          let shown: { file: string; tag: string }[] = [];
          for (const file of others) {
            const bytes = await svc.store.read(branch, file);
            if (!bytes) continue;
            let text: string;
            try {
              text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
            } catch {
              continue;
            }
            const want = before.replace(/\s+/g, " ").trim();
            for (const el of textElements(text, templated(file))) if (el.text === want) shown.push({ file, tag: el.tag });
            if (shown.length > 40) break;
          }
          if (shown.length > 1 && tag && shown.some((e) => e.tag === tag)) shown = shown.filter((e) => e.tag === tag);
          if (shown.length > 1) ambiguous = true;
          const holds = shown.map((e) => e.file);
          if (!ambiguous && holds.length === 1) {
            const got = await saveIn(holds[0]!);
            if (typeof got !== "string") return got;
            if (got === "ambiguous") ambiguous = true;
          }
        }
      }
      return fail(
        ambiguous ? 409 : 404,
        ambiguous ? "These words appear more than once in the site’s files, so Outboard can’t tell which to change. Comment on it and mention @Claude instead." : "Outboard couldn’t find these words in the site’s files (they may come from data or a script). Comment on it and mention @Claude instead.",
      );
    }

    if (sub === "/api/notifications" && method === "GET") {
      const since = url.searchParams.get("since") ?? undefined;
      const active = (await activeScope()).scope;
      const threads: Thread[] = [];
      for (const scope of new Set(["main", active])) {
        if ((await svc.branchFor(scope)) !== null) threads.push(...(await svc.threads(scope)).threads);
      }
      const muted = user.muted ?? [];
      const items = deriveNotifications(threads, user.handle, settings.config.agents.map((a) => a.id), { role: user.role, ...(since ? { since } : {}) }).filter((n) => !muted.includes(n.kind));
      return json({ items });
    }

    return fail(404, "Not found.");
  }

  async function respond(req: Request, sub: string, ctx: HandleContext | undefined): Promise<Response> {
    try {
      return await route(req, sub, ctx);
    } catch (error) {
      if (error instanceof HttpError) return fail(error.status, error.message);
      if (error instanceof BodyTooLarge) return fail(413, error.message);
      if (error instanceof ImageError) return fail(error.status, error.message);
      if (error instanceof StoreConflictError) return fail(409, error.message);
      if (error instanceof GithubRateLimitError) {
        const res = fail(503, error.message);
        res.headers.set("Retry-After", String(Math.ceil(error.retryAfter)));
        return res;
      }
      console.error("[outboard]", error);
      return fail(500, error instanceof Error ? `Outboard hit a problem: ${error.message}` : "Outboard hit a problem.");
    }
  }

  // A release's preview is locked to the team: only a deployment of
  // a release's branch that forwards to the live Outboard.
  const deployedBranch = options.deployBranch ?? deployBranch() ?? null;
  const homeOrigin = outboardUrl ? originOf(outboardUrl) : null;
  const lock = homeOrigin && gated(deployedBranch) ? previewGate({ home: homeOrigin, basePath, branch: deployedBranch, ...(options.siteFetch ? { fetch: options.siteFetch } : {}) }) : async () => null;

  return {
    basePath,
    async handle(req, ctx) {
      const url = new URL(req.url);
      const path = url.pathname;
      // OAuth discovery at the site's root (RFC 8414, RFC 9728).
      const known = wellKnownSub(path, basePath);
      if (known) return respond(req, known, ctx);
      if (basePath !== "" && path !== basePath && !path.startsWith(`${basePath}/`)) return null;
      // Not the live Outboard: hand it there, before anything is set up here —
      // a preview needs no store, no secret and no token.
      const home = forwardTarget(req, outboardUrl, basePath);
      if (home) return forward(req, home, { branch: options.deployBranch ?? deployBranch() ?? null, ...(options.siteFetch ? { fetch: options.siteFetch } : {}) });
      return respond(req, path.slice(basePath.length), ctx);
    },
    idle: async () => {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    async agentToken(agent, scope = "*") {
      const r = await ready();
      const now = Date.now();
      return r.signer.sign({ typ: "agent", agent, scope, iat: now, exp: now + AGENT_TOKEN_TTL_MS });
    },
    async signInLink(email, origin) {
      const r = await ready();
      const now = Date.now();
      const token = await r.signer.sign({ typ: "invite", email: email.trim().toLowerCase(), iat: now, exp: now + INVITE_TTL_MS });
      return `${origin.replace(/\/+$/, "")}${basePath}/auth/callback?token=${encodeURIComponent(token)}`;
    },
    async service() {
      return (await ready()).service;
    },
    async draftCorpus() {
      const branch = options.deployBranch ?? deployBranch();
      if (!branch) return null;
      const r = await ready();
      if (!r.corpus || r.corpus.repoPath === null) return null;
      const store = r.service.store;
      // The head asked fresh: a reload right after a save shows that save.
      const commit = await store.head?.(branch, { fresh: true });
      if (!commit) return null;
      return { files: (await r.corpus.on(store, commit)).files, commit };
    },
    tick,
    async whoIs(req) {
      const r = await ready();
      const settings = await r.service.settings();
      const user = await sessionUser(req, r, settings);
      if (!user) return null;
      const role = roleOf(settings.config, user);
      return { handle: user.handle, name: user.name, email: user.email, role: user.role, can: { edit: !!role.edit, publish: !!role.publish, manage: !!role.manage } };
    },
    signInPath(next = "/") {
      return `${basePath || "/"}?next=${encodeURIComponent(safeNext(next))}`;
    },
    gate: (req) => lock(req),
    async siteSetting(id) {
      const settings = await (await ready()).service.settings();
      return Object.hasOwn(settings.config.siteSettings ?? {}, id) ? settings.config.siteSettings![id] : undefined;
    },
    async slack(ask, origin) {
      if (!isAsk(ask)) return;
      lastOrigin ??= origin ?? null;
      await answerSlack(ask);
    },
    async work(id, origin, sent, picture) {
      const received = Date.now();
      if (!agentModel) return;
      lastOrigin ??= origin ?? null;
      const parsed = parseThreadId(id);
      if (!parsed) return;
      const { service } = await ready();
      // Read together: each is a few round trips on a fresh isolate.
      const [thread, settings] = await Promise.all([service.thread(parsed.scope, parsed.number).catch(() => null), service.settings()]);
      if (picture !== undefined) {
        // A quick change's after picture, for the reply that made it.
        const agent = settings.config.agents.find((a) => a.id === thread?.agent?.id);
        const deps = agent ? await agentDeps() : null;
        if (agent && deps) await pictureAfter(deps, agent, id, picture);
        return;
      }
      if (!thread?.agent || thread.resolved) return;
      // A run that stopped half done (its host stopped it) is picked up again.
      // So is this very run, tried again by its host: a job is named by when it was sent.
      const run = typeof sent === "number" ? String(sent) : undefined;
      const stuck = thread.agent.state === "working" && (Date.parse(thread.agent.updatedAt) < Date.now() - STALE_RUN_MS || (run !== undefined && thread.agent.run === run));
      await runner.run(stuck ? { ...thread, agent: { ...thread.agent, state: "queued" } } : thread, settings.config.agents, typeof sent === "number" ? { ...(sent <= received ? { queue: received - sent } : {}), run } : undefined);
    },
  };
}

export { escapeHtml };
