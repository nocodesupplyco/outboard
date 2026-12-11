// Files people attach to a comment: images, PDFs, spreadsheets,
// documents — written beside their thread like an agent's screenshot
// (contracts §1), named so the name alone says whose they are and what
// they are: `<n>.<commentId>.<name>.<ext>`. A comment's `attachments` lists
// them, agent's pictures and people's files alike. Pure: the overlay
// shares the names and kinds.

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 6;
export const MAX_FILES_BYTES = 20 * 1024 * 1024;

/** How a file shows and how an agent reads it: a picture, a PDF and text
 *  as themselves, an Office file as its words, video and audio as a
 *  player in the comment (a model sees only that one is there), and any
 *  other document as a chip to open or download. */
export type FileKind = "image" | "pdf" | "text" | "office" | "video" | "audio" | "doc";

/** Every type a comment may carry, by extension: its media type and how it shows. */
export const FILE_TYPES: Record<string, { type: string; kind: FileKind }> = {
  png: { type: "image/png", kind: "image" },
  jpg: { type: "image/jpeg", kind: "image" },
  jpeg: { type: "image/jpeg", kind: "image" },
  webp: { type: "image/webp", kind: "image" },
  gif: { type: "image/gif", kind: "image" },
  avif: { type: "image/avif", kind: "image" },
  svg: { type: "image/svg+xml", kind: "doc" },
  heic: { type: "image/heic", kind: "doc" },
  pdf: { type: "application/pdf", kind: "pdf" },
  csv: { type: "text/csv", kind: "text" },
  tsv: { type: "text/tab-separated-values", kind: "text" },
  txt: { type: "text/plain", kind: "text" },
  md: { type: "text/markdown", kind: "text" },
  json: { type: "application/json", kind: "text" },
  docx: { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "office" },
  xlsx: { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "office" },
  pptx: { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "office" },
  key: { type: "application/vnd.apple.keynote", kind: "doc" },
  pages: { type: "application/vnd.apple.pages", kind: "doc" },
  numbers: { type: "application/vnd.apple.numbers", kind: "doc" },
  zip: { type: "application/zip", kind: "doc" },
  mp4: { type: "video/mp4", kind: "video" },
  mov: { type: "video/quicktime", kind: "video" },
  webm: { type: "video/webm", kind: "video" },
  mp3: { type: "audio/mpeg", kind: "audio" },
  m4a: { type: "audio/mp4", kind: "audio" },
  wav: { type: "audio/wav", kind: "audio" },
  ogg: { type: "audio/ogg", kind: "audio" },
};

/** What a file input offers to pick. */
export const FILE_ACCEPT = ["image/*", "video/*", "audio/*", ...Object.keys(FILE_TYPES).map((e) => `.${e}`)].join(",");

const EXT = Object.keys(FILE_TYPES).join("|");

/** Names a thread's files may have: `<n>.<ext>` (its screenshot), `<n>.<commentId>.<ext>` (an agent's picture), `<n>.<commentId>.<name>.<ext>` (a file someone attached). */
export const FILE_NAME = new RegExp(`^([1-9][0-9]{0,8})(?:(?:\\.(c[0-9]{1,6}))?\\.(webp|png)|\\.(c[0-9]{1,6})\\.([A-Za-z0-9][A-Za-z0-9_-]{0,59})\\.(${EXT}))$`);

export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1]!.toLowerCase() : "";
}

export function fileType(name: string): { type: string; kind: FileKind } | null {
  const ext = extOf(name);
  return Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext]! : null;
}

/** A picked file's name made safe to store: its stem as letters, digits, `-` and `_`, its extension as is. */
export function safeName(original: string): { stem: string; ext: string } | null {
  const ext = extOf(original);
  if (!Object.hasOwn(FILE_TYPES, ext)) return null;
  const stem =
    original
      .slice(0, original.length - ext.length - 1)
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^[-_]+|-+$/g, "")
      .slice(0, 48) || "file";
  return { stem, ext };
}

/** Stored names for one comment's files, in order; the same stem twice gets `-2`, `-3`. */
export function attachmentNames(n: number, commentId: string, originals: string[]): string[] {
  const used = new Set<string>();
  return originals.map((o) => {
    const s = safeName(o) ?? { stem: "file", ext: "bin" };
    let stem = s.stem;
    for (let i = 2; used.has(`${stem}.${s.ext}`); i++) stem = `${s.stem}-${i}`;
    used.add(`${stem}.${s.ext}`);
    return `${n}.${commentId}.${stem}.${s.ext}`;
  });
}

/** The name a person sees: what they attached (`pricing-v2.pdf`), or `Screenshot.webp` for an agent's picture. */
export function fileLabel(stored: string): string {
  const m = FILE_NAME.exec(stored);
  if (!m) return stored;
  return m[3] ? `Screenshot.${m[3]}` : `${m[5]}.${m[6]}`;
}

/** An image the overlay draws inline (a thumbnail); everything else is a file chip. */
export function isPicture(stored: string): boolean {
  return fileType(stored)?.kind === "image";
}

/** How the overlay's viewer shows a file: a picture large, video and
 *  audio playing, a PDF in its frame, text as text; anything else is its
 *  name and a download. */
export function previewKind(name: string): "image" | "video" | "audio" | "pdf" | "text" | "file" {
  const kind = fileType(name)?.kind;
  return kind === "image" || kind === "video" || kind === "audio" || kind === "pdf" || kind === "text" ? kind : "file";
}
