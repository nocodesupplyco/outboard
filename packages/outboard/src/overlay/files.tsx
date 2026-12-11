// Files on a comment: what the composer holds before sending, how a
// sent file shows while it uploads and after, and the row of file chips
// after a comment's words, each opening the viewer. A picked
// picture shows at once from the device (an object URL) and keeps showing
// from it after the save, so nothing reloads; a large photo is scaled down
// to 2560px before it goes.

import { FILE_ACCEPT, fileLabel, fileType, isPicture, MAX_FILE_BYTES, MAX_FILES, previewKind, safeName } from "../server/attachments.js";
import { getApi } from "./actions.js";
import type { ReactNode } from "react";
import { useApp, store, type Shot } from "./store.js";
import { Close, FileIcon } from "./ui/icons.js";

export { FILE_ACCEPT, MAX_FILES };

/** A file in the composer, not sent yet. */
export interface PendingFile {
  id: string;
  name: string;
  type: string;
  size: number;
  blob: Blob;
  /** An object URL, for its thumbnail. */
  url: string;
  picture: boolean;
}

let seq = 0;

/** Picked, pasted or dropped files as the composer holds them; a type
 *  Outboard doesn't keep, or one too large, comes back as the reason. */
export function pick(list: FileList | File[], already: number): { files: PendingFile[]; error: string | null } {
  const files: PendingFile[] = [];
  let error: string | null = null;
  for (const f of Array.from(list)) {
    // A pasted screenshot has a generic name, or none.
    const name = f.name && f.name !== "image.png" ? f.name : `Pasted-image.${(f.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`;
    const safe = safeName(name);
    if (!safe) {
      error = `${name} isn’t a type Outboard keeps. Attach a picture, a video, audio, a PDF, a spreadsheet or a document.`;
      continue;
    }
    if (already + files.length >= MAX_FILES) {
      error = `Attach at most ${MAX_FILES} files to one comment.`;
      break;
    }
    // Photos shrink before they go; anything else must fit as it is.
    if (f.size > MAX_FILE_BYTES && !shrinkable(f.type)) {
      error = `${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`;
      continue;
    }
    files.push({ id: `f${++seq}`, name, type: f.type || fileType(name)?.type || "", size: f.size, blob: f, url: URL.createObjectURL(f), picture: fileType(name)?.kind === "image" });
  }
  return { files, error };
}

export function release(files: PendingFile[]): void {
  for (const f of files) URL.revokeObjectURL(f.url);
}

const shrinkable = (type: string) => /^image\/(png|jpeg|webp)$/.test(type);
const LONG_EDGE = 2560;

/** A large photo, scaled to 2560px on its long edge and re-encoded; small ones, and everything else, as they are. */
async function shrink(f: PendingFile): Promise<{ name: string; blob: Blob }> {
  if (!shrinkable(f.blob.type) || f.size < 1.5 * 1024 * 1024) return { name: f.name, blob: f.blob };
  try {
    const bmp = await createImageBitmap(f.blob);
    const scale = Math.min(1, LONG_EDGE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.86));
    // WebP where the browser writes it (Safari doesn't: JPEG, unless it has alpha to keep).
    let out = await encode("image/webp");
    if (!out || out.type !== "image/webp") out = f.blob.type === "image/png" ? await encode("image/png") : await encode("image/jpeg");
    if (!out || out.size >= f.size) return { name: f.name, blob: f.blob };
    const ext = out.type === "image/webp" ? "webp" : out.type === "image/png" ? "png" : "jpg";
    return { name: f.name.replace(/\.[^.]+$/, `.${ext}`), blob: out };
  } catch {
    return { name: f.name, blob: f.blob };
  }
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("Couldn’t read the file."));
    reader.readAsDataURL(blob);
  });
}

/** The files as the server takes them: `{ name, data }`, photos shrunk. */
export async function encode(files: PendingFile[]): Promise<{ name: string; data: string }[]> {
  return Promise.all(
    files.map(async (f) => {
      const { name, blob } = await shrink(f);
      if (blob.size > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
      return { name, data: await base64(blob) };
    }),
  );
}

// ------------------------------------------------------------- sent files

/** Files shown from the device, by the name a comment lists them under:
 *  `local-<n>` while sending, then the stored name too. */
const local = new Map<string, { label: string; picture: boolean; url: string }>();

/** Names for the stand-in comment, each drawn from the device until it's saved. */
export function standIns(files: PendingFile[]): string[] {
  const keys = files.map((f) => {
    const key = `local-${f.id}`;
    local.set(key, { label: f.name, picture: f.picture, url: f.url });
    return key;
  });
  // The hairline shows from the moment it's sent, before the bytes start.
  progress(keys, 0);
  return keys;
}

/** The save answered: the stored names draw from the same device files. */
export function adopt(keys: string[], saved: string[] | undefined): void {
  keys.forEach((k, i) => {
    const l = local.get(k);
    const name = saved?.[i];
    if (l && name) local.set(name, l);
  });
}

/** Upload progress, 0–1, for the stand-in names it covers. */
export function progress(keys: string[], fraction: number): void {
  if (keys.length === 0) return;
  store.set((s) => {
    const uploads = { ...s.uploads };
    for (const k of keys) {
      if (fraction >= 1) delete uploads[k];
      else uploads[k] = fraction;
    }
    return { uploads };
  });
}

function item(scope: string, name: string) {
  const l = local.get(name);
  const label = l ? l.label : fileLabel(name);
  const href = l && name.startsWith("local-") ? null : getApi().fileUrl(scope, name);
  return { name, label, picture: l ? l.picture : isPicture(name), src: l ? l.url : href!, href };
}

/** A comment's files: one row of small chips right after its words,
 *  the same chip a waiting file is, so a thread stays short in the dock; a
 *  tap opens the viewer, stepping through all of the comment's files. */
export function Attachments({ scope, names, by }: { scope: string; names: string[]; by: string }) {
  const uploads = useApp((s) => s.uploads);
  if (names.length === 0) return null;
  const items = names.map((n) => item(scope, n));
  const shots: Shot[] = items.map((f) => ({ src: f.src, alt: `${f.label}, attached by ${by}`, title: f.label, kind: previewKind(f.label), ...(f.href ? { download: `${f.href}?download` } : {}) }));
  return (
    <ul className="files" aria-label="Attached files">
      {items.map((f, i) => (
        <li key={f.name} className="filepill">
          <button type="button" className="filepill__open" aria-label={`View ${f.label}`} title={f.label} onClick={() => store.set({ modal: { kind: "shot", images: shots, index: i } })}>
            <Lead picture={f.picture} src={f.src} />
            <span className="filepill__name">{f.label}</span>
          </button>
          <Upload at={uploads[f.name]} />
        </li>
      ))}
    </ul>
  );
}

function Lead({ picture, src }: { picture: boolean; src: string }) {
  return (
    <span className="filepill__lead" aria-hidden="true">
      {picture ? <img src={src} alt="" loading="lazy" /> : <FileIcon size={14} />}
    </span>
  );
}

/** A hairline that fills as the file uploads: there while it goes, gone once saved. */
function Upload({ at }: { at: number | undefined }) {
  if (at === undefined) return null;
  return (
    <span className="upload" role="progressbar" aria-label="Uploading" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at * 100)}>
      <span className="upload__fill" style={{ transform: `scaleX(${Math.max(0.04, at)})` }} />
    </span>
  );
}

/** The composer's files, above its words: each a small chip — a
 *  thumbnail or a file icon, the name, and its ✕ at the end past a hairline
 *  — so a waiting file reads as one thing to take back, not a card. A tap on
 *  the chip previews it from the device, before it's sent. */
export function PendingStrip({ files, onRemove, lead }: { files: PendingFile[]; onRemove: (id: string) => void; /** What the box picked on the page, first. */ lead?: ReactNode }) {
  if (files.length === 0 && !lead) return null;
  const shots: Shot[] = files.map((f) => ({ src: f.url, alt: f.name, title: f.name, kind: previewKind(f.name) }));
  return (
    <ul className="pending" aria-label="Attached files">
      {lead}
      {files.map((f, i) => (
        <li key={f.id} className="filepill">
          <button type="button" className="filepill__open" aria-label={`View ${f.name}`} title={f.name} onClick={() => store.set({ modal: { kind: "shot", images: shots, index: i } })}>
            <Lead picture={f.picture} src={f.url} />
            <span className="filepill__name">{f.name}</span>
          </button>
          <button type="button" className="filepill__remove" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f.id)}>
            <Close size={12} />
          </button>
        </li>
      ))}
    </ul>
  );
}
