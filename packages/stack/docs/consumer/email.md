---
title: Email Block
description: Send transactional email from Bun with interchangeable SMTP, Resend, Postmark, SendGrid and application adapters.
type: reference
topics: [email, smtp, resend, postmark, sendgrid, nodemailer, mailbox, notifications]
related:
  title: Related
  links: [auth.md, env.md, jobs.md, development.md]
---

# Email Block

Use `@prinpo/stack/email` in server code or a standalone Bun script. It needs no server, Auth, Jobs, database, React or global configuration. Create one client per sender configuration. Applications own templates, localization, recipient policy and delivery infrastructure.

## Send a notification

Run this example with Bun. The in-memory adapter captures the message locally.

```ts
import { createEmail, mailbox, type EmailClient } from "@prinpo/stack/email";

function notifyExportReady(email: EmailClient, to: string, download: URL) {
  return email.send({
    to,
    subject: "Your export is ready",
    text: `Download your export here:\n${download.href}`,
  });
}

const inbox = mailbox();
const email = createEmail({
  from: { name: "Reports", email: "reports@example.test" },
  adapter: inbox,
});

const receipt = await notifyExportReady(
  email,
  "ada@example.test",
  new URL("https://app.example.test/exports/1"),
);
if (receipt.provider !== "mailbox" || !inbox.messages[0]?.text?.includes("/exports/1"))
  throw new Error("Missing export notification");
```

Each `mailbox()` owns a `messages` array of normalized snapshots in send order. Create a fresh instance per test. Messages can contain sign-in links and personal information. Keep the mailbox private and avoid using it as production storage.

## Choose a transport

Replace only the adapter when deploying the same notification. Resolve secrets in a server module after [runtime environment initialization](env.md). For example, declare `RESEND_API_KEY` as `@sensitive @dynamic @required @type=string` in the server schema and regenerate accessors. Use a provider-verified sender.

```ts
import { createEmail, resend } from "@prinpo/stack/email";

import { ENV } from "../env-gen/server";

export const email = createEmail({
  adapter: resend({ apiKey: ENV.RESEND_API_KEY }),
  from: "reports@example.com",
  timeoutMs: 15_000,
});
```

Choose one of these factories from the same import. Declare only the settings for the selected adapter.

| Factory                                                                                            | Configuration and reference                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `smtp(ENV.SMTP_URL)`                                                                               | An SMTP connection URL supplied as a string or `URL`. Keep the entire value in sensitive server configuration.                                                                                          |
| `smtp({ host: ENV.SMTP_HOST, port: 587, auth: { user: ENV.SMTP_USER, pass: ENV.SMTP_PASSWORD } })` | [Nodemailer SMTP](https://nodemailer.com/smtp) with native TLS, authentication and DKIM options. Set `secure: true` for implicit TLS on port 465. STARTTLS is required by default on plain connections. |
| `resend({ apiKey: ENV.RESEND_API_KEY, tags: [{ name: "kind", value: "export" }] })`                | [Resend Send Email](https://resend.com/docs/api-reference/emails/send-email). Optional tags.                                                                                                            |
| `postmark({ apiKey: ENV.POSTMARK_SERVER_TOKEN, messageStream: "outbound" })`                       | [Postmark Email API](https://postmarkapp.com/developer/api/email-api). Use a server token. Optional `messageStream` and `tag`.                                                                          |
| `sendGrid({ apiKey: ENV.SENDGRID_API_KEY, categories: ["exports"] })`                              | [SendGrid Mail Send](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send). Optional categories. Use `region: "eu"` for an EU regional subuser.                                       |

Use `smtp://user:password@mail.example.test:587` for STARTTLS or `smtps://user:password@mail.example.test` for implicit TLS. The default ports are 587 and 465 respectively. Port 465 also selects implicit TLS with `smtp://`. Percent-encode the username and password separately, or omit both. Stack rejects paths other than `/`, query parameters and fragments. Use the host options form for custom Nodemailer settings.

For a local [Mailpit inbox](development.md#development-compose-dependencies) use `smtp({ url: "smtp://127.0.0.1:1025", requireTLS: false })` without credentials. This explicitly permits plaintext delivery. Port 8025 serves its web UI. The adapter opens an unpooled transport per send and disables file and URL access. Stack pins Nodemailer 11.4.1 and exposes its native exports, including `createTransport` and `SMTPTransportOptions`, through `@prinpo/stack/email/nodemailer` for pooling or custom MIME handling. Keep transport settings application-controlled. Native debug logging can expose messages.

The HTTP adapters use native fetch, fixed HTTPS endpoints and no redirects. They accept a trusted `fetch(url, init)` replacement for testing or custom request handling. It receives credentials and message content. Do not log either.

## Message and result

`createEmail({ adapter, from, timeoutMs? })` returns an `EmailClient`. Call `send(message, { timeoutMs?, signal? })` with an `EmailMessage`. The options argument is optional.

- Supply `to`, `subject`, and at least one of `text` and `html`. Supplying both gives recipients a plain-text alternative. Escape untrusted input before composing HTML.
- An `EmailAddress` is a plain email string or `{ email, name? }`. Use the object for display names. Supply one address or a nonempty array for `to`, `cc` and `bcc`. Per-message `from` overrides the client default. `replyTo` takes one address. Use each email address only once across all three lists. Stack compares addresses case-insensitively. Recipients share one message, so use separate sends for private notifications.
- Use optional `messageId` for a stable Message-ID, for example `"<invoice.42@example.test>"`. Stack accepts an ASCII email-style identifier up to 254 characters with optional surrounding angle brackets and adds the brackets when absent. SMTP passes it to Nodemailer, and HTTP adapters submit a `Message-ID` header. Providers may rewrite or reject it. Reuse an ID only for the same logical message. Applications still own duplicate prevention.
- Optional `headers` accepts application-controlled `X-*` metadata, `List-Unsubscribe` and `List-Unsubscribe-Post`. Names must be unique regardless of case. Stack reserves `Message-ID`, envelope and MIME headers and blocks provider controls such as `X-SMTPAPI`, `X-PM-*`, `X-SES-*`, `X-Mailgun-*`, `X-Postmark-*`, `X-Sendgrid-*` and `X-Resend-*`. Use single-line values without control characters for headers, names, filenames and subjects.
- Optional `attachments` accepts a nonempty list of `EmailAttachment` objects such as `{ filename: "report.csv", content: new TextEncoder().encode(csv), contentType: "text/csv" }`. Pass a nonempty `Uint8Array`. Stack copies the bytes before dispatch and handles wire encoding. Provider limits, sender verification and permitted attachment types still apply.
- To embed an inline attachment in HTML, set `cid: "logo@example.test"` on the attachment and reference it with `<img src="cid:logo@example.test">`. Supply the bare ID without angle brackets or the `cid:` prefix. Use an email-style ID or a token starting with a letter or digit and containing only ASCII letters, digits, dots, underscores, plus signs and hyphens. IDs must be unique ignoring case and at most 254 characters. Stack requires an HTML body and maps inline attachments to SMTP MIME parts or the provider's [Resend](https://resend.com/docs/dashboard/emails/attachments), [Postmark](https://postmarkapp.com/developer/api/email-api) or [SendGrid](https://www.twilio.com/docs/sendgrid/api-reference/mail-send/mail-send) fields.

A resolved `EmailResult` contains the adapter's `provider` and optional `id`. HTTP adapters return the provider's receipt ID when available. SMTP returns the supplied or generated Message-ID and a `rejected` address list when some recipients were refused. Inspect it before deciding whether to resend to anyone. If all recipients are refused the call rejects. SendGrid may return no ID. Acceptance does not guarantee inbox delivery. Handle bounces and events through your provider.

## Failures and cancellation

Catch `EmailError` and branch on `code` (`EmailErrorCode`). Errors expose `provider`, optional numeric HTTP or SMTP `status`, and optional invalid `field`. Built-in adapters omit raw causes, credentials and response bodies.

| Code                                                  | What to check                                                                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `configuration`, `invalid_message`                    | Check the named field. Invalid provider settings or client timeouts can throw during setup. Message validation rejects before dispatch. |
| `authentication`, `rejected`                          | Check credentials, sender permissions, recipients and provider policy.                                                                  |
| `rate_limit`, `unavailable`                           | Check provider limits and health. Apply application-specific backoff.                                                                   |
| `timeout`, `aborted`, `transport`, `invalid_response` | Acceptance may be unknown. Reconcile with the provider before retrying.                                                                 |

For SMTP, a temporary 4xx reply maps to `unavailable`. Credential failures map to `authentication`, permanent envelope or message refusals to `rejected`, failed TLS negotiation to `transport` and malformed protocol replies to `invalid_response`.

The default deadline is 10 seconds. Use a positive integer number of milliseconds up to 2147483647 on the client or per send. A caller's `AbortSignal` can cancel sooner. Stack stops waiting and signals the transport. An already accepted message cannot be recalled. There are no automatic retries. For durable work, call the same notification from a [Jobs handler](jobs.md) and decide how to prevent duplicate sends.

## Auth callbacks

Pass the runtime client to application-owned [Auth delivery callbacks](auth.md#delivery-adapters). Keep schema generation independent of runtime configuration. Await the send inside each callback so failures propagate and the callback resolves to void.

```ts
import type { EmailClient } from "@prinpo/stack/email";

import { sendResetPassword } from "@prinpo/stack/auth";
import { magicLink } from "@prinpo/stack/auth/plugins";

export function authOptions(email?: EmailClient) {
  return {
    emailAndPassword: {
      enabled: true,
      sendResetPassword: sendResetPassword(
        email &&
          (async ({ user, url }) => {
            await email.send({ to: user.email, subject: "Reset password", text: url });
          }),
      ),
    },
    plugins: [
      magicLink({
        sendMagicLink:
          email &&
          (async ({ email: to, url }) => {
            await email.send({ to, subject: "Sign in", text: url });
          }),
      }),
    ],
  };
}
```

Use `authOptions()` for generation and `authOptions(email)` in the runtime instance. Auth development logging still applies. Never expose a general-purpose send endpoint to the browser.

## Application adapters

Implement `EmailAdapter` to call another service or use provider-specific SDK features. The adapter receives a validated `PreparedEmail` with a resolved sender, object addresses and recipient arrays. Respect the signal and return an `EmailReceipt`. Use a stable, public provider name. Throw `EmailError` with safe metadata for known failures. Other exceptions become `transport` errors.

```ts
import type { EmailAdapter, PreparedEmail } from "@prinpo/stack/email";

export function internalMail(
  submit: (message: PreparedEmail, signal: AbortSignal) => Promise<string>,
): EmailAdapter<"internal"> {
  return {
    provider: "internal",
    async send(message, { signal }) {
      return { id: await submit(message, signal) };
    },
  };
}
```
