import type { EmailClient } from "@prinpo/stack/email";

import { createEmail, smtp } from "@prinpo/stack/email";

/** Unauthenticated and unencrypted for the local Compose inbox only. */
export function mailpitEmail(endpoint: string) {
  const { hostname, port } = new URL(endpoint);
  return createEmail({
    from: "stack@example.test",
    adapter: smtp({ host: hostname, port: Number(port || 1025), requireTLS: false }),
    timeoutMs: 5000,
  });
}

export function notifyExportReady(email: EmailClient, to: string, download: URL) {
  return email.send({
    to,
    subject: "Your export is ready",
    text: `Download your export here:\n${download.href}`,
  });
}
