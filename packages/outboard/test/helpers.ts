import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createOutboard, memoryStore, type Outboard, type OutboardOptions, type MemoryStore } from "../src/server/index.js";

export const ORIGIN = "http://localhost:4400";

export const USERS = {
  $schema: "outboard-users/v0.1",
  users: [
    { email: "cobie@example.com", name: "Cobie Moss", handle: "cobie", role: "admin" },
    { email: "ana@example.com", name: "Ana Ruiz", handle: "ana", role: "editor" },
    { email: "bo@example.com", name: "Bo Lee", handle: "bo", role: "commenter" },
  ],
};

export const CONFIG = {
  $schema: "outboard/v0.1",
  site: { name: "Test Site", url: ORIGIN },
  agents: [{ id: "claude", name: "Claude", context: "You edit the test site.", skills: [] }],
  tags: ["copy", "design", "bug", "seo", "a11y", "content", "layout"],
};

export const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

export function seededStore(): MemoryStore {
  return memoryStore({
    files: {
      "outboard/users.json": JSON.stringify(USERS),
      "outboard/outboard.json": JSON.stringify(CONFIG),
    },
  });
}

export function testOutboard(extra: Partial<OutboardOptions> = {}): { outboard: Outboard; store: MemoryStore } {
  const store = (extra.store as MemoryStore | undefined) ?? seededStore();
  const outboard = createOutboard({
    store,
    secret: "test-secret-0123456789abcdef0123456789",
    mailer: null,
    tagger: null,
    // A developer's machine: requests at localhost get their sign-in link on the page.
    dev: true,
    capturer: { capture: async () => new Uint8Array(Buffer.from(PNG_1PX, "base64")) },
    ...extra,
  });
  return { outboard, store };
}

export interface Client {
  cookie: string;
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  json<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T; res: Response }>;
}

export function client(outboard: Outboard, cookie = ""): Client {
  const c: Client = {
    cookie,
    async call(method, path, body, headers = {}) {
      const init: RequestInit = {
        method,
        headers: {
          ...(c.cookie ? { cookie: c.cookie } : {}),
          // As the overlay sends them: a type only with a body.
          ...(method !== "GET" && method !== "HEAD" ? { origin: ORIGIN } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
      };
      if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
      const res = await outboard.handle(new Request(`${ORIGIN}${path}`, init));
      if (!res) throw new Error(`not an Outboard route: ${path}`);
      return res;
    },
    async json(method, path, body) {
      const res = await c.call(method, path, body);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, res };
    },
  };
  return c;
}

/** Sign in through the real flow: start → devLink (or the mailed link, with
 *  a test mailer's `mailbox`) → callback → cookies. */
export async function signIn(outboard: Outboard, email: string, mailbox?: { link: string }[]): Promise<Client> {
  const anon = client(outboard);
  // With a live site address the link is only printed, so it is read from there.
  const printed: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void printed.push(args.join(" "));
  let start: Awaited<ReturnType<Client["json"]>>;
  try {
    start = await anon.json("POST", "/outboard/api/auth/start", { email, next: "/pricing" });
  } finally {
    console.log = log;
  }
  const sent = start.body.devLink ?? mailbox?.at(-1)?.link ?? printed.map((line) => /sign-in link for .*: (\S+)$/.exec(line)?.[1]).find(Boolean);
  if (!sent) throw new Error(`no devLink for ${email}: ${JSON.stringify(start.body)}`);
  const link = new URL(sent);
  const cb = await outboard.handle(new Request(link));
  const cookies = cb!.headers.getSetCookie().map((c) => c.split(";")[0]!);
  return client(outboard, cookies.join("; "));
}

// --- git -------------------------------------------------------------------

export function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function tempRepo(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-test-"));
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", dir]);
  for (const [path, content] of Object.entries({ "README.md": "# test\n", ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}

export function outboardRepo(): string {
  return tempRepo({
    "outboard/users.json": `${JSON.stringify(USERS, null, 2)}\n`,
    "outboard/outboard.json": `${JSON.stringify(CONFIG, null, 2)}\n`,
    ".gitignore": ".outboard/\n",
  });
}
