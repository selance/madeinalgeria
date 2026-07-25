/**
 * Send every template, once, to a single inbox — the end-to-end check that
 * export:html can't give you: real Resend delivery, real From identities, real
 * SPF/DKIM alignment, real rendering in the actual mail client.
 *
 *   RESEND_API_KEY=re_xxx pnpm --filter @mia/email send:test -- --to you@example.com
 *
 * The key is read from the environment and never stored here. Get it from the
 * same place production does:
 *
 *   cd apps/api && pnpm exec wrangler secret list --env production   # confirms it exists
 *
 * Each template is sent under the SAME identity production would use, which is
 * the point: auth mail from the auth subdomain, bulk mail from the sending
 * subdomain. If a domain is not verified in Resend, only that group fails, and
 * the summary tells you which one.
 */
import {
  campaignEmail,
  changeEmailNotification,
  changePasswordConfirmation,
  createResendSender,
  deleteAccountConfirmationEmail,
  listUnsubscribeHeaders,
  newsletterConfirmEmail,
  newsletterWelcomeEmail,
  resetPasswordEmail,
  verificationEmail,
} from "../src/index";
import { sample } from "../emails/preview-data";

/** Mirrors AUTH_EMAIL_FROM in apps/api/wrangler.jsonc. */
const AUTH_FROM = "صُنع في الجزائر | Made in Algeria <hello@auth.madeinalgeria.dev>";
/** Mirrors NOTIFY_EMAIL_FROM in apps/api/wrangler.jsonc. */
const NOTIFY_FROM = "صُنع في الجزائر | Made in Algeria <notify@mail.madeinalgeria.dev>";

/** Resend's default rate limit is 2 requests/second; stay comfortably under. */
const DELAY_MS = 700;

type Identity = "auth" | "notify";
interface Case {
  name: string;
  identity: Identity;
  /**
   * `subject` is optional because campaignEmail has none — a campaign's subject
   * is authored per-blast in admin, not baked into the template. `subject`
   * below supplies the stand-in for that case.
   */
  mail: { subject?: string; html: string; text: string };
  /** Subject to send when the template doesn't carry one. */
  subject?: string;
  /** Bulk mail carries the RFC 8058 one-click pair in production. */
  unsubscribeUrl?: string;
}

const CASES: Case[] = [
  {
    name: "verification",
    identity: "auth",
    mail: verificationEmail({ username: sample.username, verificationUrl: sample.verificationUrl }),
  },
  {
    name: "reset-password",
    identity: "auth",
    mail: resetPasswordEmail({ username: sample.username, resetUrl: sample.resetUrl }),
  },
  {
    name: "password-changed",
    identity: "auth",
    mail: changePasswordConfirmation({
      username: sample.username,
      ipAddress: "41.102.14.7",
      userAgent: "Chrome على Windows",
    }),
  },
  {
    name: "change-email",
    identity: "auth",
    mail: changeEmailNotification({
      username: sample.username,
      oldEmail: "moncef@example.com",
      newEmail: "moncef@madeinalgeria.dev",
      confirmUrl: sample.confirmEmailUrl,
    }),
  },
  {
    name: "delete-account",
    identity: "auth",
    mail: deleteAccountConfirmationEmail({
      username: sample.username,
      confirmationUrl: sample.deleteUrl,
    }),
  },
  {
    name: "newsletter-confirm",
    identity: "notify",
    mail: newsletterConfirmEmail({ confirmUrl: sample.newsletterConfirmUrl }),
  },
  {
    name: "newsletter-welcome",
    identity: "notify",
    mail: newsletterWelcomeEmail({ unsubscribeUrl: sample.unsubscribeUrl }),
    unsubscribeUrl: sample.unsubscribeUrl,
  },
  {
    name: "campaign",
    identity: "notify",
    subject: "نشرة صُنع في الجزائر",
    mail: campaignEmail({
      contentHtml:
        "<p>مرحباً منصف،</p><p>هذه رسالة اختبار للتأكد من أن رسائل النشرة تصل وتُعرض بشكل صحيح.</p>",
      unsubscribeUrl: sample.unsubscribeUrl,
    }),
    unsubscribeUrl: sample.unsubscribeUrl,
  },
];

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

const to = arg("--to") ?? process.env.TEST_EMAIL_TO;
const apiKey = process.env.RESEND_API_KEY;

if (!apiKey) {
  console.error("RESEND_API_KEY is not set. Pass it in the environment, never as a flag.");
  process.exit(1);
}
if (!to) {
  console.error("No recipient. Pass --to you@example.com (or set TEST_EMAIL_TO).");
  process.exit(1);
}

const only = arg("--only");
const cases = only ? CASES.filter((c) => c.name === only) : CASES;
if (!cases.length) {
  console.error(`No template named "${only}". Known: ${CASES.map((c) => c.name).join(", ")}`);
  process.exit(1);
}

const senders: Record<Identity, ReturnType<typeof createResendSender>> = {
  auth: createResendSender(apiKey, AUTH_FROM),
  notify: createResendSender(apiKey, NOTIFY_FROM),
};

console.log(`Sending ${cases.length} template(s) to ${to}\n`);

const failures: { name: string; identity: Identity; error: string }[] = [];

for (const [i, c] of cases.entries()) {
  const label = `${c.name.padEnd(20)} ${c.identity.padEnd(7)}`;
  try {
    await senders[c.identity].send({
      to,
      // Prefixed so a test blast is never mistaken for the real thing, and so
      // the whole run threads together in the inbox.
      subject: `[TEST] ${c.mail.subject ?? c.subject ?? c.name}`,
      html: c.mail.html,
      text: c.mail.text,
      tags: [{ name: "category", value: "send-test" }],
      ...(c.unsubscribeUrl ? { headers: listUnsubscribeHeaders(c.unsubscribeUrl) } : {}),
    });
    console.log(`  ok    ${label}`);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    failures.push({ name: c.name, identity: c.identity, error });
    console.log(`  FAIL  ${label} ${error}`);
  }
  if (i < cases.length - 1) await new Promise((r) => setTimeout(r, DELAY_MS));
}

console.log();
if (!failures.length) {
  console.log(`All ${cases.length} sent. Check ${to} — including the spam folder.`);
  process.exit(0);
}

console.error(`${failures.length}/${cases.length} failed:\n`);
for (const f of failures) console.error(`  ${f.name} (${f.identity}): ${f.error}`);

// The most likely cause, and the one worth calling out by name.
const domains = new Set(failures.map((f) => (f.identity === "auth" ? "auth" : "mail")));
console.error(
  `\nIf every failure is one identity, the likely cause is an unverified sending domain in Resend: ` +
    `${[...domains].map((d) => `${d}.madeinalgeria.dev`).join(", ")}. ` +
    `Verify it (SPF + DKIM) under Domains in the Resend dashboard.`,
);
process.exit(1);
