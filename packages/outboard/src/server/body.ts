// Request bodies, read once and never past a cap. A declared
// Content-Length over the cap is refused before a byte is read; anything
// else streams in and stops at the first chunk that passes it, so a body
// that lies about its length, or names none, can't fill memory. The same
// reader serves the Web adapters (a Request's stream) and node:http (an
// IncomingMessage is an async iterable of chunks).

/** The most any request may carry: one comment's files (20 MB, attachments.ts) as base64 in JSON, and room to spare. */
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024;

export class BodyTooLarge extends Error {
  readonly status = 413;
  constructor() {
    super("The request is too large.");
  }
}

type Chunks = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>;

/** The body's bytes, at most `max` of them; BodyTooLarge past that. */
export async function readCapped(body: Chunks | null | undefined, max: number, declared?: string | null): Promise<Uint8Array> {
  const length = declared ? Number(declared) : NaN;
  if (Number.isFinite(length) && length > max) throw new BodyTooLarge();
  if (!body) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  const take = (chunk: Uint8Array | string): boolean => {
    const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
    size += bytes.byteLength;
    if (size > max) return false;
    parts.push(bytes);
    return true;
  };
  if (isStream(body)) {
    const reader = body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!take(value)) {
          await reader.cancel().catch(() => undefined);
          throw new BodyTooLarge();
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    for await (const chunk of body) if (!take(chunk)) throw new BodyTooLarge();
  }
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** A Request's body, at most `max` bytes. */
export function requestBytes(req: Request, max = MAX_REQUEST_BYTES): Promise<Uint8Array> {
  return readCapped(req.body, max, req.headers.get("content-length"));
}

/** A Request's body as text, at most `max` bytes. */
export async function requestText(req: Request, max = MAX_REQUEST_BYTES): Promise<string> {
  return new TextDecoder().decode(await requestBytes(req, max));
}

function isStream(body: Chunks): body is ReadableStream<Uint8Array> {
  return typeof (body as ReadableStream<Uint8Array>).getReader === "function";
}
