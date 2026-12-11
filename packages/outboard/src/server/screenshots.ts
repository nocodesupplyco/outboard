// Screenshots and attachments: images written beside their thread
// (contracts §1). Only WebP and PNG, checked by their bytes as well as
// their label, and capped so a thread file never balloons the repo. The
// files people attach are checked here too.

import { FILE_TYPES, MAX_FILE_BYTES, MAX_FILES, MAX_FILES_BYTES, safeName } from "./attachments.js";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export type ImageType = "image/webp" | "image/png";

export class ImageError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export function extensionOf(type: ImageType): "webp" | "png" {
  return type === "image/webp" ? "webp" : "png";
}

/** A `data:image/webp;base64,…` or `data:image/png;base64,…` URL → bytes and type. */
export function decodeDataUrl(dataUrl: unknown): { bytes: Uint8Array; type: ImageType } {
  if (typeof dataUrl !== "string") throw new ImageError("The screenshot must be a data URL.");
  const m = /^data:(image\/(?:webp|png));base64,([A-Za-z0-9+/=\s]*)$/.exec(dataUrl);
  if (!m) throw new ImageError("The screenshot must be a base64 data URL of type image/webp or image/png.");
  if ((m[2]!.length * 3) / 4 > MAX_IMAGE_BYTES + 4) throw new ImageError("The screenshot is larger than 2 MB.", 413);
  return decodeBase64Image(m[2]!, m[1] as ImageType);
}

/** Base64 image bytes, sniffed; `declared` must agree when given. */
export function decodeBase64Image(base64: string, declared?: ImageType): { bytes: Uint8Array; type: ImageType } {
  const bytes = new Uint8Array(Buffer.from(base64.replace(/\s+/g, ""), "base64"));
  if (bytes.length === 0) throw new ImageError("The image is empty.");
  if (bytes.length > MAX_IMAGE_BYTES) throw new ImageError("The image is larger than 2 MB.", 413);
  const type = sniffImage(bytes);
  if (type === null) throw new ImageError("The image is not a WebP or PNG file.");
  if (declared && declared !== type) throw new ImageError(`The image says ${declared} but is ${type}.`);
  return { bytes, type };
}


export function screenshotName(n: number, type: ImageType): string {
  return `${n}.${extensionOf(type)}`;
}

export function attachmentName(n: number, commentId: string, type: ImageType): string {
  return `${n}.${commentId}.${extensionOf(type)}`;
}

/** What a comment's `files` sent: `[{ name, data }]`, base64 each — checked
 *  against the types, counts and sizes a comment may carry. An
 *  image's bytes must be the image its name says. */
export function decodeUploads(raw: unknown): { name: string; bytes: Uint8Array }[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ImageError("`files` must be a list of { name, data }.");
  if (raw.length > MAX_FILES) throw new ImageError(`Attach at most ${MAX_FILES} files to one comment.`);
  let total = 0;
  return raw.map((f: unknown) => {
    const { name, data } = (f ?? {}) as { name?: unknown; data?: unknown };
    if (typeof name !== "string" || typeof data !== "string") throw new ImageError("Each file must be { name, data } with base64 data.");
    const label = name.slice(0, 200);
    const safe = safeName(label);
    if (!safe) throw new ImageError(`${label} isn’t a type Outboard keeps. Attach an image, a PDF, a spreadsheet or a document.`, 415);
    if ((data.length * 3) / 4 > MAX_FILE_BYTES + 4) throw new ImageError(`${label} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, 413);
    const bytes = new Uint8Array(Buffer.from(data.replace(/\s+/g, ""), "base64"));
    if (bytes.length === 0) throw new ImageError(`${label} is empty.`);
    if (bytes.length > MAX_FILE_BYTES) throw new ImageError(`${label} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, 413);
    total += bytes.length;
    if (total > MAX_FILES_BYTES) throw new ImageError(`One comment’s files may add up to ${MAX_FILES_BYTES / 1024 / 1024} MB.`, 413);
    const expected = FILE_TYPES[safe.ext]!;
    if (expected.kind === "image" && sniffPicture(bytes) !== expected.type) throw new ImageError(`${label} isn’t the image its name says.`);
    return { name: label, bytes };
  });
}

/** PNG, WebP, JPEG, GIF or AVIF by their first bytes. */
export function sniffPicture(bytes: Uint8Array): string | null {
  const own = sniffImage(bytes);
  if (own) return own;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && String.fromCharCode(...bytes.slice(0, 4)) === "GIF8") return "image/gif";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp" && /^avi[fs]$/.test(String.fromCharCode(...bytes.slice(8, 12)))) return "image/avif";
  return null;
}
