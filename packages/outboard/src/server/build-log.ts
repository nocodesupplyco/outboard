// Why a build failed, in the host's own words. GitHub carries a build's
// outcome and a link to the host's dashboard, never its output, so the
// lines come from the host's API, with a token the site's owner chose to
// add. Without one nothing here runs. Cloudflare's Workers Builds first;
// another host is another reader of the same shape.

/** The account and build a failed Workers Builds check links to:
 *  `https://dash.cloudflare.com/<account>/workers/services/view/<worker>/production/builds/<build>`.
 *  Null for anything else, so the token only ever goes to Cloudflare's
 *  API with ids of the expected shape. */
export function cloudflareBuild(detailsUrl: string): { account: string; build: string } | null {
  let url: URL;
  try {
    url = new URL(detailsUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "dash.cloudflare.com") return null;
  const m = /^\/([0-9a-f]{32})\/workers\/.*\/builds\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(url.pathname);
  return m ? { account: m[1]!.toLowerCase(), build: m[2]!.toLowerCase() } : null;
}

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
/** Lines that say what went wrong, as build tools write them. */
const WRONG = /\berror\b|\bERR!|\bfailed\b|\bfailure\b|cannot find|not found|unexpected|exit code [1-9]|✘|✗/i;
const MAX_LOG = 3000;
const TAIL = 30;

/** The part of a build's output worth an agent's reading: the first line
 *  that names an error with what follows it, else the last lines; at most
 *  `MAX_LOG` characters, cut from the top. */
export function errorLines(lines: string[]): string {
  const clean = lines.map((l) => l.replace(ANSI, "").replace(/\s+$/, "")).filter((l) => l !== "");
  const first = clean.findIndex((l) => WRONG.test(l));
  const from = first === -1 ? Math.max(0, clean.length - TAIL) : Math.max(0, Math.min(first - 2, clean.length - TAIL));
  let text = clean.slice(from, from + 60).join("\n");
  if (first !== -1 && from + 60 < clean.length) text += `\n…\n${clean.slice(Math.max(from + 60, clean.length - 8)).join("\n")}`;
  return text.length > MAX_LOG ? `…${text.slice(text.length - MAX_LOG)}` : text;
}

interface CfLogs {
  success?: boolean;
  result?: { lines?: [number, string][]; cursor?: string; truncated?: boolean } | null;
}

/** A failed Workers Build's error lines; null when the check isn't
 *  Cloudflare's, the token can't read it, or it has no output. Never
 *  throws: a build log is a help, not something a run depends on. */
export async function cloudflareBuildLog(detailsUrl: string, token: string, doFetch: typeof fetch = fetch): Promise<string | null> {
  const found = cloudflareBuild(detailsUrl);
  if (!found) return null;
  const lines: string[] = [];
  let cursor: string | undefined;
  try {
    // A log comes in pages; a long one is read to its end, within reason.
    for (let page = 0; page < 20; page++) {
      const res = await doFetch(`https://api.cloudflare.com/client/v4/accounts/${found.account}/builds/builds/${found.build}/logs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) break;
      const body = (await res.json()) as CfLogs;
      const got = body.result?.lines ?? [];
      for (const line of got) if (Array.isArray(line) && typeof line[1] === "string") lines.push(...line[1].split("\n"));
      const next = body.result?.cursor;
      if (!body.result?.truncated || !next || next === cursor || got.length === 0) break;
      cursor = next;
    }
  } catch {
    // What was read so far still says something.
  }
  const text = errorLines(lines);
  return text === "" ? null : text;
}
