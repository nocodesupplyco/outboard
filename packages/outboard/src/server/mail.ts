// Mail for magic links (contracts §3 Auth): Resend's HTTP API when
// RESEND_API_KEY and OUTBOARD_MAIL_FROM are set; otherwise nothing is sent and
// the link goes to the console (and to the page, for a local request).

export interface MagicLinkMail {
  to: string;
  name: string;
  link: string;
  siteName: string;
  /** An admin sent it from Settings › People: a 7-day link, not one they asked for. */
  invite?: { from: string };
}

export interface Mailer {
  /** What the console calls it. */
  name: string;
  sendMagicLink(mail: MagicLinkMail): Promise<void>;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function resendMailer(opts: { apiKey: string; from: string; endpoint?: string; fetch?: typeof fetch }): Mailer {
  const doFetch = opts.fetch ?? fetch;
  return {
    name: "Resend",
    async sendMagicLink({ to, name, link, siteName, invite }) {
      const subject = invite ? `${invite.from} added you to ${siteName}` : `Sign in to ${siteName}`;
      const lead = invite ? `${invite.from} added you to ${siteName}. Use this link to sign in. It works for 7 days, and once you're in you can save a passkey.` : `Use this link to sign in to ${siteName}. It works for 15 minutes.`;
      const after = invite ? "If you weren't expecting it, you can ignore this email." : "If you did not ask for it, ignore this email.";
      const text = `Hi ${name},\n\n${lead}\n\n${link}\n\n${after}`;
      const html = `<p>Hi ${escapeHtml(name)},</p><p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(link)}">Sign in to ${escapeHtml(siteName)}</a></p><p style="color:#5f5d57">${escapeHtml(after)}</p>`;
      const res = await doFetch(opts.endpoint ?? "https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: opts.from, to: [to], subject, text, html }),
      });
      if (!res.ok) throw new Error(`Resend refused the email (${res.status}): ${(await res.text()).slice(0, 200)}`);
    },
  };
}

/** The mailer the environment sets up, or null (console + devLink). */
export function mailerFromEnv(): Mailer | null {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.OUTBOARD_MAIL_FROM;
  if (apiKey && from) return resendMailer({ apiKey, from });
  return null;
}
