// The sign-in page at GET /outboard (contracts §3), self-contained: the
// design brief's tokens (§1), Geist served from Outboard itself, and the
// HIG rules for sign-in (design-brief §3e): a passkey first, an emailed link
// when a mailer is set up, and a link an admin copied. Everything
// interpolated is escaped; the script reads its inputs from data attributes.

import { RELEASE_HUES } from "./hues.js";
import { type Theme, themeDeclarations, themeSheet, withScheme } from "./theme.js";
import { escapeHtml } from "./mail.js";
import { VERSION } from "./version.js";
import type { ConsentView } from "./oauth.js";
import type { SiteLogo } from "./types.js";

export interface SignInPageInput {
  base: string;
  siteName: string;
  next: string;
  /** Signed in already: their name. */
  signedInAs?: string | null;
  /** A link that expired or no longer signs in; single sign-on that named
   *  nobody (`sso`) or someone who isn't one of the site's people (`stranger`). */
  error?: "expired" | "unknown" | "sso" | "stranger" | null;
  /** Single sign-on is set up: its button, to `<base>/sso`. A string is
   *  the provider's name, for the button's words. */
  sso?: boolean | string;
  /** Outboard can't sign anyone in right now, and why. */
  problem?: string | null;
  /** Whether an emailed link is offered: a mailer is set up, or the request
   *  is local (the link then shows on the page). Default true. */
  email?: boolean;
  /** A link an admin copied, opened: who it signs in, and the token
   *  its Continue button sends. */
  invite?: { token: string; name: string } | null;
  /** The site's base tokens from outboard.json. */
  theme?: Theme;
  /** An app asking to work as the signed-in person: its Allow and Cancel. */
  consent?: ConsentView | null;
  /** The site's logo, above the card's words. */
  logo?: SiteLogo;
  /** Where signing in leads, when it is one of the site's gated pages: its title. */
  going?: string | null;
  /** Nobody can sign in yet: the first person sets the site up, proving it
   *  is theirs with the GitHub token the deployment holds. */
  claim?: boolean;
  /** The deployment has no way in to its repository yet: where to make the
   *  token, and which host to give it to. Nothing else is offered. */
  needsToken?: { repo: string; link: string; host: "cloudflare" | "vercel" | null } | null;
}

const CSS = `
@font-face { font-family: "Outboard Geist"; src: url("__BASE__/fonts/Geist-latin.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Outboard Geist Mono"; src: url("__BASE__/fonts/GeistMono-latin.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
/* The release colour, registered so it can be animated: every tint below is
   mixed from it, so one transition carries the shell, its edge, the head and
   the page behind it from one colour to the next. */
@property --rel { syntax: "<color>"; inherits: true; initial-value: #1d7a55; }
${themeSheet(":root")}
:root {
  --shell-w: calc(360px * var(--outboard-zoom));
  /* Softer than the dock's over a site: on its own plain page the shell needs little lift. */
  --hud-shadow: 0 6px 24px color-mix(in oklab, var(--outboard-color-dark) 7%, transparent), 0 1px 2px rgba(0, 0, 0, 0.04);
  --rel: var(--rel-green);
  /* How long one colour takes to become the next, once they start to drift. */
  --drift: 8s;
  /* The dock's shell, and behind it the page: the shell's colour at 20%. */
  --shell: color-mix(in oklab, var(--rel) 13%, var(--paper));
  --page: color-mix(in oklab, var(--shell) 20%, var(--paper));
  transition: --rel var(--drift) ease-in-out;
}
/* Touch: the same design, every length 1.25 times, as the overlay draws it. */
@media (pointer: coarse) { :root { --outboard-zoom: 1.25; } }
@media (prefers-color-scheme: dark) { :root { --hud-shadow: 0 6px 24px rgba(0, 0, 0, 0.3), 0 1px 2px rgba(0, 0, 0, 0.3); } }
html[data-hue="green"] { --rel: var(--rel-green); } html[data-hue="clay"] { --rel: var(--rel-clay); } html[data-hue="amber"] { --rel: var(--rel-amber); }
html[data-hue="olive"] { --rel: var(--rel-olive); } html[data-hue="moss"] { --rel: var(--rel-moss); } html[data-hue="teal"] { --rel: var(--rel-teal); }
html[data-hue="blue"] { --rel: var(--rel-blue); } html[data-hue="indigo"] { --rel: var(--rel-indigo); } html[data-hue="violet"] { --rel: var(--rel-violet); }
html[data-hue="plum"] { --rel: var(--rel-plum); } html[data-hue="rose"] { --rel: var(--rel-rose); }
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; }
p, h1 { margin: 0; }
body {
  min-height: 100vh; min-height: 100dvh;
  display: grid; place-items: center;
  padding: 24px max(8px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  background: var(--page); color: var(--ink);
  font: 450 var(--t)/var(--lh) var(--font-sans); letter-spacing: -0.005em;
  -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
}
/* The dock's shell: the release row on it, one lifted paper card below. */
.dock {
  width: 100%; max-width: var(--shell-w);
  display: flex; flex-direction: column; gap: var(--u); padding: calc(var(--u) + 1px);
  background: var(--shell); border: 1px solid color-mix(in oklab, var(--rel) 26%, transparent); border-radius: var(--rtray);
  box-shadow: var(--hud-shadow);
}
.dock__head { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--u) * 3); min-height: var(--row); padding-left: calc(var(--u) * 2); margin-bottom: var(--u); }
.dock__name { display: inline-flex; align-items: center; gap: calc(var(--u) * 1.5); font-weight: var(--wt); color: color-mix(in oklab, var(--rel) 55%, var(--ink)); white-space: nowrap; }
.dot { height: 9px; aspect-ratio: 101 / 82; background: var(--rel); flex: none; -webkit-mask: var(--mark) center / 100% 100% no-repeat; mask: var(--mark) center / 100% 100% no-repeat; }
/* The dock's status tag, holding the version. */
.state {
  display: inline-flex; align-items: center; height: var(--row); padding: 0 calc(var(--u) * 2.25);
  border-radius: var(--rseg); color: color-mix(in oklab, var(--rel) 55%, var(--ink)); background: color-mix(in oklab, var(--rel) 10%, var(--paper));
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--rel) 16%, transparent); white-space: nowrap;
  font: 400 var(--tm)/var(--lhm) var(--font-mono); letter-spacing: 0.04em; font-variant-numeric: tabular-nums;
}
.dock__card { background: var(--paper); border-radius: var(--rdock); box-shadow: var(--lift); padding: calc(var(--u) * 5) calc(var(--u) * 4) calc(var(--u) * 4); }
.logo { display: block; margin-bottom: calc(var(--u) * 4); }
.logo img { display: block; height: calc(var(--u) * 8); width: auto; max-width: 100%; object-fit: contain; object-position: left center; }
h1 { font-size: var(--t); line-height: var(--lh); font-weight: var(--wt); margin-bottom: var(--u); }
p { color: var(--muted); }
section > p:not(.error), .card > p:not(.error) { margin-bottom: calc(var(--u) * 4); }
/* The card is only as tall as what it holds: nothing below its last line but its padding. */
section > p:last-child, .card > p:last-child { margin-bottom: 0; }
label { display: block; font-weight: var(--wt); margin-bottom: calc(var(--u) * 1.5); }
input {
  display: block; width: 100%; height: var(--h); padding: 0 calc(var(--u) * 3);
  border: 1px solid var(--edge-control); border-radius: var(--r); background: var(--field); color: var(--ink);
  font: inherit; letter-spacing: inherit;
}
/* Under 16px Safari zooms the page to a field: 16px is the floor on touch. */
@media (pointer: coarse) { input { font-size: max(16px, var(--t)); } }
input::placeholder { color: var(--faint); opacity: 1; }
input:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; border-color: transparent; }
input[aria-invalid="true"] { border-color: var(--danger); }
.error { color: var(--danger); font-size: var(--ts); font-weight: var(--wts); line-height: var(--lhs); margin-top: calc(var(--u) * 1.5); min-height: var(--lhs); }
/* Buttons: filled in ink as the dock's primary; .secondary outlined, a hairline and no shadow. */
button, .button {
  display: flex; align-items: center; justify-content: center; gap: calc(var(--u) * 1.5);
  width: 100%; height: var(--h); margin-top: calc(var(--u) * 2); padding: 0 calc(var(--u) * 3);
  border: 1px solid var(--accent); border-radius: var(--r); background: var(--accent); color: var(--accent-ink); box-shadow: var(--raise-fill);
  font: inherit; font-weight: var(--wt); letter-spacing: inherit; text-decoration: none; cursor: pointer; white-space: nowrap;
  -webkit-tap-highlight-color: transparent; transition: background var(--motion-micro), opacity var(--motion-micro);
}
@media (hover: hover) { button:hover:not(:disabled), .button:hover { opacity: 0.88; } }
button.secondary, .button.secondary { background: var(--paper); color: var(--ink); border-color: var(--edge-control); box-shadow: none; }
@media (hover: hover) { button.secondary:hover:not(:disabled), .button.secondary:hover { background: var(--hud-active); opacity: 1; } }
section > button:first-of-type, .card > .button, #consent > button:first-of-type { margin-top: 0; }
#consent { margin-bottom: calc(var(--u) * 3); }
/* A field's button sits a little further below it than its label above. */
.error + button { margin-top: calc(var(--u) * 3); }
button[disabled] { opacity: 0.45; cursor: default; }
:focus { outline: none; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.dev { margin-top: calc(var(--u) * 4); padding-top: calc(var(--u) * 3); border-top: 1px solid var(--rule-c); font-size: var(--ts); line-height: var(--lhs); color: var(--muted); }
.dev p { margin-bottom: var(--u); }
.dev a { color: var(--ink); font-weight: var(--wt); word-break: break-all; }
.or { display: flex; align-items: center; gap: calc(var(--u) * 3); margin: calc(var(--u) * 4) 0 calc(var(--u) * 3); color: var(--faint); font-size: var(--ts); font-weight: var(--wts); line-height: var(--lhs); }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--rule-c); }
.steps { margin: calc(var(--u) * 4) 0; padding-left: calc(var(--u) * 6); display: grid; gap: calc(var(--u) * 3); }
.steps a { color: inherit; text-underline-offset: 2px; }
#claim input + label { display: block; margin-top: calc(var(--u) * 5); }
.steps code { font-family: "Outboard Geist Mono", ui-monospace, monospace; font-size: var(--ts); }
.help { margin-top: calc(var(--u) * 3); font-size: var(--ts); font-weight: var(--wts); line-height: var(--lhs); }
#passkey-error { margin-top: calc(var(--u) * 1.5); }
/* An error takes room only when it says something. */
.error:empty { min-height: 0; margin: 0; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { :root { transition: none; } *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; } }
`;

// The colour drifts: ten seconds after the page opens, the shell
// starts through every release colour in a shuffled order, each taking
// --drift to become the next; never with reduced motion, and resting while
// the page is out of sight.
const DRIFT = `
(function () {
  var html = document.documentElement;
  var hues = ${JSON.stringify(["green", ...RELEASE_HUES])};
  var still = window.matchMedia("(prefers-reduced-motion: reduce)");
  var step = parseFloat(getComputedStyle(html).getPropertyValue("--drift")) * 1000 || 8000;
  var queue = [], timer = null;
  var shuffle = function () {
    var a = hues.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    if (a[0] === html.getAttribute("data-hue")) a.push(a.shift());
    return a;
  };
  var next = function () {
    if (!queue.length) queue = shuffle();
    html.setAttribute("data-hue", queue.shift());
    timer = setTimeout(next, step);
  };
  var stop = function () { clearTimeout(timer); timer = null; };
  var start = function (delay) { stop(); if (!still.matches && !document.hidden) timer = setTimeout(next, delay); };
  start(10000);
  document.addEventListener("visibilitychange", function () { document.hidden ? stop() : start(step); });
  if (still.addEventListener) still.addEventListener("change", function () { still.matches ? stop() : start(step); });
})();
`;

const SCRIPT = `
(function () {
  // Opening /outboard brings the dock back to a tab Open live site kept it out of.
  try { sessionStorage.removeItem("outboard_off"); } catch (e) {}
  var root = document.getElementById("outboard-signin");
  if (!root) return;
  var base = root.getAttribute("data-base");
  var next = root.getAttribute("data-next");
  var form = document.getElementById("form");
  var sent = document.getElementById("sent");
  var email = document.getElementById("email");
  var err = document.getElementById("email-error");
  var submit = document.getElementById("submit");
  var resend = document.getElementById("resend");
  var sentTo = document.getElementById("sent-to");
  var dev = document.getElementById("dev");
  var devLink = document.getElementById("dev-link");
  var signout = document.getElementById("signout");
  var timer = null;
  // Passkeys: binary fields travel as base64url.
  var b64 = function (buf) { var b = new Uint8Array(buf), s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""); };
  var unb64 = function (t) { var s = atob(t.replace(/-/g, "+").replace(/_/g, "/")), b = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
  var post = function (path, body) {
    return fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify(body || {}) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (b) { if (!res.ok) throw new Error(b.error || "Something went wrong. Try again in a moment."); return b; }); });
  };
  var cancelled = function (e) { return e && (e.name === "NotAllowedError" || e.name === "AbortError"); };
  var canPasskey = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  var device = function () {
    var ua = navigator.userAgent;
    return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "Chromebook" : /Linux/.test(ua) ? "Linux" : "Passkey";
  };
  var passkeyBtn = document.getElementById("passkey");
  var passkeyErr = document.getElementById("passkey-error");
  var go = function (to) { location.href = to || next || "/"; };
  if (passkeyBtn && canPasskey) {
    passkeyBtn.hidden = false;
    var or = document.getElementById("or");
    if (or) or.hidden = false;
    if (submit) submit.className = "secondary";
    passkeyBtn.addEventListener("click", function () {
      passkeyBtn.disabled = true;
      passkeyErr.textContent = "";
      post("/api/auth/passkey/options").then(function (o) {
        var pk = o.publicKey;
        pk.challenge = unb64(pk.challenge);
        return navigator.credentials.get({ publicKey: pk });
      }).then(function (c) {
        var r = c.response;
        return post("/api/auth/passkey", { next: next, credential: { id: b64(c.rawId), clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature) } });
      }).then(function (b) { go(b.next); }, function (e) {
        passkeyBtn.disabled = false;
        if (!cancelled(e)) passkeyErr.textContent = e && e.message ? e.message : "That passkey didn’t work. Try again.";
      });
    });
  }
  // A copied link: Continue signs in, then offers to save a passkey.
  var inviteSec = document.getElementById("invite");
  var saveSec = document.getElementById("save");
  if (inviteSec) {
    var cont = document.getElementById("continue");
    var inviteErr = document.getElementById("invite-error");
    cont.addEventListener("click", function () {
      cont.disabled = true;
      post("/api/auth/invite", { token: inviteSec.getAttribute("data-token") }).then(function (b) {
        if (!canPasskey) return go();
        inviteSec.hidden = true;
        saveSec.hidden = false;
      }, function (e) { cont.disabled = false; inviteErr.textContent = e.message; });
    });
    var saveBtn = document.getElementById("save-passkey");
    var saveErr = document.getElementById("save-error");
    document.getElementById("not-now").addEventListener("click", function () { go(); });
    saveBtn.addEventListener("click", function () {
      saveBtn.disabled = true;
      saveErr.textContent = "";
      post("/api/passkeys/options").then(function (o) {
        var pk = o.publicKey;
        pk.challenge = unb64(pk.challenge);
        pk.user.id = unb64(pk.user.id);
        pk.excludeCredentials = pk.excludeCredentials.map(function (x) { return { type: x.type, id: unb64(x.id) }; });
        return navigator.credentials.create({ publicKey: pk });
      }).then(function (c) {
        var r = c.response;
        if (!r.getPublicKey || !r.getAuthenticatorData) throw new Error("This browser can’t save passkeys. Update it, or sign in from another.");
        return post("/api/passkeys", { name: device(), credential: { id: b64(c.rawId), clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.getAuthenticatorData()), publicKey: b64(r.getPublicKey()), alg: r.getPublicKeyAlgorithm() } });
      }).then(function () { go(); }, function (e) {
        saveBtn.disabled = false;
        if (!cancelled(e)) saveErr.textContent = e && e.message ? e.message : "The passkey wasn’t saved. Try again.";
      });
    });
  }
  var valid = function (v) { return /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v); };
  var showError = function (text) {
    if (!err || !email) return;
    err.textContent = text || "";
    email.setAttribute("aria-invalid", text ? "true" : "false");
  };
  if (email) email.addEventListener("blur", function () {
    var v = email.value.trim();
    showError(v === "" || valid(v) ? "" : "Enter an email address like name@example.com.");
  });
  var countdown = function () {
    var left = 30;
    resend.disabled = true;
    resend.textContent = "Resend link in " + left + "s";
    clearInterval(timer);
    timer = setInterval(function () {
      left -= 1;
      if (left <= 0) { clearInterval(timer); resend.disabled = false; resend.textContent = "Resend link"; }
      else resend.textContent = "Resend link in " + left + "s";
    }, 1000);
  };
  var send = function (address) {
    submit.disabled = true;
    return fetch(base + "/api/auth/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email: address, next: next })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        submit.disabled = false;
        if (!res.ok) { showError(body.error || "The link could not be sent. Try again in a moment."); return; }
        document.getElementById("start").hidden = true;
        sent.hidden = false;
        sentTo.textContent = address;
        if (body.devLink) { dev.hidden = false; devLink.href = body.devLink; devLink.textContent = body.devLink; }
        countdown();
      });
    }, function () {
      submit.disabled = false;
      showError("The link could not be sent: the site did not answer. Check your connection and try again.");
    });
  };
  if (form) form.addEventListener("submit", function (e) {
    e.preventDefault();
    var v = email.value.trim();
    if (!valid(v)) { showError("Enter an email address like name@example.com."); email.focus(); return; }
    showError("");
    send(v);
  });
  var claim = document.getElementById("claim");
  if (claim) claim.addEventListener("submit", function (e) {
    e.preventDefault();
    var say = function (m) { document.getElementById("claim-error").textContent = m; };
    var go = document.getElementById("claim-submit");
    var who = document.getElementById("claim-name").value.trim();
    var at = document.getElementById("claim-email").value.trim();
    var code = document.getElementById("claim-code").value.trim();
    if (!who) { say("Enter your name."); return; }
    if (!valid(at)) { say("Enter an email address like name@example.com."); return; }
    if (!code) { say("Paste the GitHub token you gave this site."); return; }
    say("");
    go.disabled = true;
    fetch(base + "/api/auth/claim", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ name: who, email: at, code: code, next: next }) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.ok && body.then) { location.href = body.then; return; }
        go.disabled = false;
        say(body.error || "Outboard couldn’t be set up just now. Try again in a moment.");
      }); }, function () { go.disabled = false; say("The site did not answer. Check your connection and try again."); });
  });
  if (resend) resend.addEventListener("click", function () { send(sentTo.textContent); });
  if (signout) signout.addEventListener("click", function () {
    fetch(base + "/api/auth/signout", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ next: location.pathname + location.search }) })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.then) location.href = d.then; else location.reload(); }, function () { location.reload(); });
  });
})();
`;

export function signInPage(input: SignInPageInput): string {
  const e = escapeHtml;
  const base = input.base;
  // Where signing in leads: a gated page by its title, else commenting on the site.
  const going = input.going ? e(input.going) : null;
  const heading = going ? `Sign in to see ${going}` : "Sign in to comment";
  const logo = !input.logo
    ? ""
    : typeof input.logo === "string"
      ? `<div class="logo"><img src="${e(input.logo)}" alt="${e(input.siteName)}"></div>`
      : `<div class="logo"><picture><source srcset="${e(input.logo.dark)}" media="(prefers-color-scheme: dark)"><img src="${e(input.logo.light)}" alt="${e(input.siteName)}"></picture></div>`;
  const email = input.email !== false;
  const again = email ? "Enter your email for a new one." : "Ask an admin for a new one.";
  const errorText =
    input.error === "expired"
      ? `That sign-in link has expired. ${again}`
      : input.error === "unknown"
        ? `That sign-in link is no longer valid. ${again}`
        : input.error === "stranger"
          ? `Single sign-on worked, but your email isn’t one of ${input.siteName}’s people yet. Ask an admin to add you.`
          : input.error === "sso"
            ? "Single sign-on couldn’t tell who you are. Try again, or sign in another way."
            : (input.problem ?? "");
  const ssoError = input.error === "sso" || input.error === "stranger";
  // The provider's name is the site's own setting: one line of plain words.
  const provider = typeof input.sso === "string" ? input.sso.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  const sso = input.sso
    ? `<a class="button" id="sso" href="${e(base)}/sso?next=${encodeURIComponent(input.next)}">Continue with ${provider ? e(provider) : "single sign-on"}</a>
        <p class="error" id="sso-error" role="alert">${ssoError ? e(errorText) : ""}</p>
        <div class="or">or</div>`
    : "";
  const emailForm = `<div class="or" id="or" hidden>or</div>
        <form id="form" novalidate>
        <label for="email">Email</label>
        <input id="email" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="send" inputmode="email" placeholder="name@example.com" aria-describedby="email-error" required>
        <p class="error" id="email-error" role="alert">${sso && ssoError ? "" : e(errorText)}</p>
        <button type="submit" id="submit"${input.sso ? ' class="secondary"' : ""}>Email me a sign-in link</button>
      </form>`;
  const body = input.consent
    ? `<h1>Connect ${e(input.consent.app)}</h1>
      <p>${e(input.consent.app)} at ${e(input.consent.host)} wants to work in ${e(input.siteName)} as you, ${e(input.consent.name)}. It can ${e(input.consent.can)}, and everything it does is signed with your name.</p>
      <form id="consent" method="post" action="${e(base)}/oauth/authorize">
        <input type="hidden" name="consent" value="${e(input.consent.token)}">
        <button type="submit" name="allow" value="1">Allow</button>
        <button type="submit" class="secondary" name="allow" value="0">Cancel</button>
      </form>
      <p class="help">Only allow apps you use yourself. To disconnect every app, use Sign out everywhere in your profile.</p>`
    : input.invite
    ? `<section id="invite" data-token="${e(input.invite.token)}">
        <h1>${heading}</h1>
        <p>This link signs you in to ${e(input.siteName)} as ${e(input.invite.name)}.</p>
        <button type="button" id="continue">Continue as ${e(input.invite.name)}</button>
        <p class="error" id="invite-error" role="alert"></p>
      </section>
      <section id="save" hidden aria-live="polite">
        <h1>Sign in faster next time</h1>
        <p>Save a passkey and sign in with Face ID, Touch ID or your device’s screen lock — no email or password.</p>
        <button type="button" id="save-passkey">Save a passkey</button>
        <button type="button" class="secondary" id="not-now">Not now</button>
        <p class="error" id="save-error" role="alert"></p>
      </section>`
    : input.needsToken
    ? `<h1>One step left</h1>
      <p>Your site is online. Outboard keeps everything in <strong>${e(input.needsToken.repo)}</strong> on GitHub, and needs a token to save there.</p>
      <ol class="steps">
        <li><a href="${e(input.needsToken.link)}" target="_blank" rel="noopener">Make the token on GitHub</a>. Under Repository access choose “Only select repositories”, pick ${e(input.needsToken.repo.split("/")[1] ?? input.needsToken.repo)}, and press Generate.</li>
        <li>${
          input.needsToken.host === "cloudflare"
            ? "In Cloudflare’s dashboard, open this Worker’s Settings, then Variables and Secrets, and add a secret named <code>OUTBOARD_GITHUB_TOKEN</code> with the token as its value."
            : input.needsToken.host === "vercel"
              ? "In Vercel, open this project’s Settings, then Environment Variables, add <code>OUTBOARD_GITHUB_TOKEN</code> with the token as its value, and redeploy."
              : "Give it to your host as a secret named <code>OUTBOARD_GITHUB_TOKEN</code>, and redeploy if your host asks."
        }</li>
        <li>Come back to this page and reload it.</li>
      </ol>
      <a class="button" href="${e(base)}">Reload</a>`
    : input.claim
    ? `<section id="claim-start">
        <h1>Set up Outboard</h1>
        <p>You’re the first one here. Show this is your site with the GitHub token you gave it, and you’ll be its admin.</p>
        <form id="claim" novalidate>
          <label for="claim-name">Name</label>
          <input id="claim-name" name="name" type="text" autocomplete="name" maxlength="60" required>
          <label for="claim-email">Email</label>
          <input id="claim-email" name="email" type="email" autocomplete="email" autocapitalize="none" autocorrect="off" spellcheck="false" inputmode="email" placeholder="name@example.com" required>
          <label for="claim-code">GitHub token</label>
          <input id="claim-code" name="code" type="password" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-describedby="claim-error" required>
          <p class="error" id="claim-error" role="alert"></p>
          <button type="submit" id="claim-submit">Set up</button>
        </form>
        <p class="help">The token is only checked against the one this site already holds. It isn’t stored again or sent anywhere else.</p>
      </section>`
    : input.signedInAs
    ? `<h1>You’re signed in</h1>
      <p>Signed in to ${e(input.siteName)} as ${e(input.signedInAs)}.</p>
      <a class="button" href="${e(input.next)}">Continue to ${going ?? "the site"}</a>
      <button type="button" class="secondary" id="signout">Sign out</button>`
    : `<section id="start">
        <h1>${heading}</h1>
        <p>${going ? `${going} is for ${e(input.siteName)}’s team. Sign in to see it — no password.` : `Comment on ${e(input.siteName)} and work with your team — no password.`}</p>
        ${sso}
        <button type="button" id="passkey"${sso ? ' class="secondary"' : ""} hidden>Sign in with a passkey</button>
        <p class="error" id="passkey-error" role="alert">${email || (sso && ssoError) ? "" : e(errorText)}</p>
        ${email ? emailForm : `<p class="help">New here, or on a new device? Ask an admin for a sign-in link.</p>`}
      </section>
      <section id="sent" hidden aria-live="polite">
        <h1>Check your email</h1>
        <p>A sign-in link is on its way to <strong id="sent-to"></strong>. It works for 15 minutes.</p>
        <button type="button" class="secondary" id="resend">Resend link</button>
        <div class="dev" id="dev" hidden>
          <p>No mail service is set up, so the link is here and in the server console:</p>
          <a id="dev-link" href="#"></a>
        </div>
      </section>`;
  const hues = ["green", ...RELEASE_HUES];
  const hue = hues[Math.floor(Math.random() * hues.length)]!;
  return `<!doctype html>
<html lang="en" data-hue="${hue}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>Sign in · ${e(input.siteName)}</title>
<style>${withScheme(CSS.replaceAll("__BASE__", e(base)) + (input.theme ? `:root { ${themeDeclarations(input.theme)} }` : ""), input.theme?.color?.scheme)}</style>
</head>
<body>
<main class="dock" id="outboard-signin" data-base="${e(base)}" data-next="${e(input.next)}">
  <div class="dock__head">
    <span class="dock__name"><span class="dot" aria-hidden="true"></span>Outboard</span>
    <span class="state" aria-label="Version ${e(VERSION)}">v${e(VERSION)}</span>
  </div>
  <div class="dock__card card">
  ${input.consent ? "" : logo}${body}
  </div>
</main>
<script>${SCRIPT}${DRIFT}</script>
</body>
</html>`;
}
