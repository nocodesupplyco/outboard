// What the canvas remembers between visits, in this browser only:
// each page's picture and its length, by site, release and path. A page's
// remembered picture shows the moment the canvas opens and its length keeps
// the row where it was; each page is still loaded once per visit, in the
// background, to take a fresh one. IndexedDB, because pictures outgrow
// localStorage; any failure (a private window, storage turned off) just
// means nothing is remembered.

export interface Tone {
  bg: string;
  fg: string;
}

export interface Shot {
  /** A data URL; empty when only the page's length and tone are known (a phone takes no picture). */
  url: string;
  /** The page's full length at a desktop's width. */
  height: number;
  /** The page's own background and text colours: its stand-in until a picture or the page is up. */
  tone?: Tone;
  at: number;
  /** This picture was left for other browsers (server/shots.ts), or came from them. */
  shared?: boolean;
}

const DB = "outboard-canvas";
const STORE = "shots";
/** Kept for the most recently taken this many pages; older ones are dropped. */
const KEEP = 120;

let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function done<T>(req: IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

/** Every remembered page whose key starts with `prefix`, by key. */
export async function recall(prefix: string): Promise<Map<string, Shot>> {
  const out = new Map<string, Shot>();
  try {
    const d = await db();
    if (!d) return out;
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    const tx = d.transaction(STORE, "readonly").objectStore(STORE);
    const [keys, values] = await Promise.all([done(tx.getAllKeys(range)), done(tx.getAll(range))]);
    (keys ?? []).forEach((k, i) => {
      const v = (values ?? [])[i] as Shot | undefined;
      if (v && typeof v.url === "string" && typeof v.height === "number") out.set(String(k), v);
    });
  } catch {
    /* nothing remembered */
  }
  return out;
}

let writes = 0;

export async function remember(key: string, shot: Shot): Promise<void> {
  try {
    const d = await db();
    if (!d) return;
    d.transaction(STORE, "readwrite").objectStore(STORE).put(shot, key);
    // Now and then, keep only the newest.
    if (++writes % 20 === 0) await prune(d);
  } catch {
    /* not remembered */
  }
}

async function prune(d: IDBDatabase): Promise<void> {
  const tx = d.transaction(STORE, "readwrite").objectStore(STORE);
  const [keys, values] = await Promise.all([done(tx.getAllKeys()), done(tx.getAll())]);
  if (!keys || !values || keys.length <= KEEP) return;
  const old = keys.map((k, i) => ({ k, at: (values[i] as Shot | undefined)?.at ?? 0 })).sort((a, b) => b.at - a.at).slice(KEEP);
  const w = d.transaction(STORE, "readwrite").objectStore(STORE);
  for (const { k } of old) w.delete(k);
}
