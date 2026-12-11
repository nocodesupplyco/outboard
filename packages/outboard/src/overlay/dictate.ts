// Dictation in the message box: the browser's own speech
// recognition writes what's said into the field as it's said. No
// dependency and no server of Outboard's: the Web Speech API is the
// browser's. Where the browser can recognise on the device (Chrome's
// on-device packs), the audio stays there; otherwise the browser sends it
// to its maker's service (Google for Chrome and Edge, Apple for Safari).
// A browser without it (Firefox) shows no microphone.

import { useCallback, useEffect, useRef, useState } from "react";

/** The slice of SpeechRecognition used here; TypeScript's DOM lib doesn't carry it. */
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type Availability = "available" | "downloading" | "downloadable" | "unavailable";
interface RecognitionClass {
  new (): Recognition;
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<Availability>;
  install?: (o: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
}

/** iOS and iPadOS 26 and 27 hear one session and are deaf to every later one until
 *  the page has sat idle about a minute (WebKit bug 321436, open as of
 *  2026-12; every browser there is WebKit). Stopping, aborting, fresh
 *  sessions and single sentences were all tried on an iPhone, and
 *  the bug's own thread has no fix short of speaking a phrase aloud before
 *  each session. A microphone that works once is worse than none, so there
 *  Outboard shows none and the keyboard's own dictation key does the job.
 *  Raise or drop the version when Apple fixes it. */
function deafAfterOne(): boolean {
  const ua = navigator.userAgent;
  const ios = /(?:iPhone|iPad|iPod).*? OS (\d+)_/.exec(ua);
  if (ios) return Number(ios[1]) >= 26;
  // An iPad asking for the desktop site says it's a Mac: its Safari version is the system's.
  const ipad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1 ? /Version\/(\d+)/.exec(ua) : null;
  return ipad ? Number(ipad[1]) >= 26 : false;
}

function recognitionClass(): RecognitionClass | null {
  if (typeof window === "undefined" || !window.isSecureContext || deafAfterOne()) return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Whether this browser can dictate at all: what shows the microphone, and what a held press asks first. */
export function canDictate(): boolean {
  return !!recognitionClass();
}

/** The page's language, else the browser's: what the person most likely speaks here. */
function language(): string {
  return document.documentElement.lang || navigator.language || "en-US";
}

// Whether this browser recognises the language on the device: asked once,
// on the first box shown, so a tap starts at once.
let local: Promise<Availability> | null = null;
function localStatus(R: RecognitionClass): Promise<Availability> {
  if (!R.available) return Promise.resolve("unavailable");
  local ??= R.available({ langs: [language()], processLocally: true }).catch(() => "unavailable" as const);
  return local;
}
let localNow: Availability = "unavailable";

/** WebKit: every browser on an iPhone or iPad, and Safari on a Mac. */
function webkit(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) || (/Safari\//.test(ua) && !/Chrome|Chromium|Edg\/|Android/.test(ua));
}

// A browser runs one session at a time, and the next start() while one is
// still ending does nothing or fails ("no microphone"), so a session that's
// let go is tracked until it has ended and the next waits for it.
// WebKit is asked to stop and given a second to end by itself, since a
// session cut off there left the microphone unusable for the next; the
// others are aborted. The set keeps a session alive until it ends: WebKit
// has collected a recogniser nothing else pointed to.
let ending: Promise<void> | null = null;
const alive = new Set<Recognition>();
function letGo(r: Recognition): void {
  r.onresult = r.onerror = r.onstart = r.onspeechstart = r.onspeechend = null;
  const soft = webkit();
  alive.add(r);
  const gone = new Promise<void>((done) => {
    r.onend = () => done();
    // An end that never comes doesn't hold the next one up.
    setTimeout(() => { if (soft && alive.has(r)) try { r.abort(); } catch { /* ended */ } }, 1000);
    setTimeout(done, soft ? 1500 : 500);
  }).then(() => { alive.delete(r); if (ending === gone) ending = null; });
  ending = gone;
  try { if (soft) r.stop(); else r.abort(); } catch { /* already ended */ }
}

/** Words joined to what's already there with one space, unless it ends in a line break. */
function join(base: string, said: string): string {
  const words = said.replace(/\s+/g, " ").trim();
  if (!words) return base;
  if (!base || /\s$/.test(base)) return base + words;
  return `${base} ${words}`;
}

const MESSAGES: Record<string, string> = {
  "not-allowed": "Microphone access is off for this site. Turn it on in the browser to dictate.",
  "service-not-allowed": "This browser doesn't allow dictation here.",
  "audio-capture": "No microphone was found.",
  network: "Dictation needs a connection in this browser.",
  "language-not-supported": "Dictation doesn't support this language here.",
};

/** How loud the voice is, 0–1, for the bars beside the microphone. A desktop
 *  Chromium that already has the microphone reads it from the microphone
 *  itself. A phone, or Safari, gives the microphone to one listener at a
 *  time, and a second would cut the recogniser off: there the level follows
 *  what the recogniser reports, speech begun and words arriving. */
class Meter {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Uint8Array<ArrayBuffer> | null = null;
  private off = false;
  private speaking = false;
  private bump = 0;
  private shown = 0;

  constructor() {
    const ua = navigator.userAgent;
    const shared = /Chrome|Chromium|Edg\//.test(ua) && !/Android|iPhone|iPad|iPod|Mobile/.test(ua);
    if (!shared || !navigator.mediaDevices?.getUserMedia || !navigator.permissions) return;
    // Only once the microphone is granted: the bars never ask a second time.
    navigator.permissions.query({ name: "microphone" as PermissionName }).then((p) => (p.state === "granted" && !this.off ? navigator.mediaDevices.getUserMedia({ audio: true }) : null)).then((stream) => {
      if (!stream) return;
      if (this.off) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;
      this.ctx = new AudioContext();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.buf = new Uint8Array(this.analyser.fftSize);
      this.ctx.createMediaStreamSource(stream).connect(this.analyser);
    }).catch(() => {});
  }

  speech(on: boolean): void { this.speaking = on; }
  heard(): void { this.bump = performance.now(); }

  /** Called once a frame. */
  level(): number {
    let target: number;
    if (this.analyser && this.buf) {
      this.analyser.getByteTimeDomainData(this.buf);
      let sum = 0;
      for (const v of this.buf) sum += ((v - 128) / 128) ** 2;
      // A speaking voice sits around 0.05–0.25 RMS.
      target = Math.min(1, Math.sqrt(sum / this.buf.length) * 5);
    } else {
      const now = performance.now();
      const fresh = Math.max(0, 1 - (now - this.bump) / 600);
      const talk = this.speaking || fresh > 0 ? 0.45 + 0.25 * Math.sin(now / 90) + 0.2 * Math.sin(now / 37) : 0;
      target = Math.max(0, Math.min(1, talk * (0.6 + 0.4 * fresh)));
    }
    // Up at once, down gently.
    this.shown = target > this.shown ? target : this.shown + (target - this.shown) * 0.18;
    return this.shown;
  }

  close(): void {
    this.off = true;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => {});
    this.stream = null; this.ctx = null; this.analyser = null;
  }
}

export interface Dictation {
  /** False where the browser has no speech recognition: show no microphone. */
  supported: boolean;
  listening: boolean;
  toggle(): void;
  /** Ends listening and keeps what's been heard (typing, sending). */
  stop(): void;
  /** Starts listening afresh, whatever it was doing: on a tap or a lift, which a browser counts as the person's own act. */
  restart(): void;
  /** The voice's level now, 0–1; read once a frame while listening. */
  level(): number;
}

/** Listening writes into `text` through `onText`: the words said so far,
 *  final and still forming, after what the box held when it started. */
export function useDictation(text: string, onText: (text: string) => void, onError: (error: string | null) => void, heard: (said: string) => string = (said) => said): Dictation {
  const R = recognitionClass();
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const meter = useRef<Meter | null>(null);
  const quiet = () => { meter.current?.close(); meter.current = null; };
  const latest = useRef({ text, onText, onError, heard });
  latest.current = { text, onText, onError, heard };
  // Bumped by every start and stop: a start that waited knows if it's still wanted.
  const turn = useRef(0);
  const watch = useRef(0);
  // The box's words as dictation last left them: where the next sentence joins on.
  const wrote = useRef(text);
  // Sentences in a row that ended with nothing heard.
  const empty = useRef(0);

  useEffect(() => {
    if (R) void localStatus(R).then((s) => (localNow = s));
  }, [R]);

  const stop = useCallback(() => {
    turn.current++;
    clearTimeout(watch.current);
    const r = rec.current;
    rec.current = null;
    // What was heard is already in the box, the forming words too, so nothing is lost by not waiting for the last result.
    if (r) letGo(r);
    quiet();
    setListening(false);
  }, []);

  // A box that goes away stops listening: the microphone never stays on.
  useEffect(() => () => {
    turn.current++;
    clearTimeout(watch.current);
    if (rec.current) letGo(rec.current);
    rec.current = null;
    quiet();
  }, []);

  const begin = useCallback((retry: boolean) => {
    if (!R) return;
    const mine = turn.current;
    const r = new R();
    const lang = language();
    r.lang = lang;
    r.interimResults = true;
    // Android's Chrome repeats earlier words in a continuous session: there it
    // takes one sentence at a time and the next tap goes on. WebKit's
    // continuous session doesn't end when asked, and the one after it then
    // fails: there it takes a sentence at a time too, and listens on with a
    // fresh session after each until it's stopped or two pass in silence.
    const cycles = webkit();
    r.continuous = !cycles && !/Android/i.test(navigator.userAgent);
    let heardSome = false;
    let failed = false;
    if (localNow === "available") r.processLocally = true;
    // Ask for the on-device pack while the tap still counts as one: the next time is private.
    else if (localNow === "downloadable" && R.install) {
      void R.install({ langs: [lang], processLocally: true }).then((ok) => { if (ok) { local = null; void localStatus(R).then((s) => (localNow = s)); } }, () => {});
    }
    const base = wrote.current;
    r.onresult = (e) => {
      heardSome = true;
      let said = "";
      for (let i = 0; i < e.results.length; i++) said += `${e.results[i]![0]!.transcript} `;
      meter.current?.heard();
      wrote.current = join(base, latest.current.heard(said));
      latest.current.onText(wrote.current);
    };
    r.onspeechstart = () => meter.current?.speech(true);
    r.onspeechend = () => meter.current?.speech(false);
    r.onstart = () => clearTimeout(watch.current);
    r.onerror = (e) => {
      clearTimeout(watch.current);
      // Silence or a stop isn't a failure.
      if (e.error === "no-speech" || e.error === "aborted") return;
      failed = true;
      latest.current.onError(MESSAGES[e.error] ?? "Dictation stopped. Try again.");
    };
    r.onend = () => {
      if (rec.current !== r) return;
      clearTimeout(watch.current);
      rec.current = null;
      empty.current = heardSome ? 0 : empty.current + 1;
      if (cycles && !failed && empty.current < 2 && turn.current === mine) { begin(false); return; }
      quiet();
      setListening(false);
    };
    rec.current = r;
    try {
      r.start();
    } catch {
      rec.current = null;
      quiet();
      setListening(false);
      latest.current.onError("Dictation couldn't start. Try again.");
      return;
    }
    // A start the browser never answers (no start, no error, no end) gets one more go, then says so.
    clearTimeout(watch.current);
    watch.current = window.setTimeout(() => {
      if (rec.current !== r || turn.current !== mine) return;
      rec.current = null;
      letGo(r);
      if (!retry) { void ending?.then(() => { if (turn.current === mine) begin(true); }); return; }
      quiet();
      setListening(false);
      latest.current.onError("Dictation couldn't start. Try again.");
    }, 2500);
  }, [R]);

  const start = useCallback(() => {
    if (!R) return;
    const mine = ++turn.current;
    wrote.current = latest.current.text;
    empty.current = 0;
    latest.current.onError(null);
    meter.current = new Meter();
    setListening(true);
    // At once when nothing is ending, so the tap itself starts it.
    if (!ending) begin(false);
    else void ending.then(() => { if (turn.current === mine) begin(false); });
  }, [R, begin]);

  const on = useRef(false);
  on.current = listening;
  const toggle = useCallback(() => (on.current ? stop() : start()), [start, stop]);
  const level = useCallback(() => meter.current?.level() ?? 0, []);
  const restart = useCallback(() => { stop(); start(); }, [start, stop]);
  return { supported: !!R, listening, toggle, stop, restart, level };
}
