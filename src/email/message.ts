import { z } from "zod";

import { EmailError } from "./errors";

const line = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n\0]+$/);
const address = z.union([
  z.email().transform((email) => ({ email, name: undefined })),
  z.object({ email: z.email(), name: line.optional() }),
]);
const recipients = z.union([address.transform((value) => [value]), z.array(address).min(1)]);
const attachment = z.object({
  filename: line,
  // Own the bytes before any adapter can yield (including SMTP's lazy import).
  content: z
    .instanceof(Uint8Array)
    .refine((bytes) => bytes.byteLength > 0)
    .transform((bytes) => Buffer.from(bytes)),
  contentType: z
    .string()
    .regex(/^[\w.+-]+\/[\w.+-]+$/)
    .optional(),
});

// Allow metadata without giving a message control over the envelope or MIME structure.
const header = z.string().regex(/^(?:X-[a-z0-9-]+|List-Unsubscribe(?:-Post)?)$/i);
const message = z.object({
  from: address,
  to: recipients,
  cc: recipients.optional(),
  bcc: recipients.optional(),
  replyTo: address.optional(),
  subject: line,
  text: z.string().min(1).optional(),
  html: z.string().min(1).optional(),
  headers: z.record(header, line).optional(),
  attachments: z.array(attachment).min(1).optional(),
});

export type EmailAddress = z.input<typeof address>;
export type EmailAttachment = z.input<typeof attachment>;
export type EmailMessage = Omit<
  z.input<typeof message>,
  "from" | "to" | "cc" | "bcc" | "attachments"
> & {
  from?: EmailAddress;
  to: EmailAddress | readonly EmailAddress[];
  cc?: EmailAddress | readonly EmailAddress[];
  bcc?: EmailAddress | readonly EmailAddress[];
  attachments?: readonly EmailAttachment[];
} & ({ text: string } | { html: string });

/** The adapter receives single mailboxes as objects and recipient lists as arrays. */
export type PreparedEmail = z.output<typeof message>;

export function prepareEmail(
  input: EmailMessage,
  from: EmailAddress,
  provider: string,
): PreparedEmail {
  const result = message.safeParse({
    ...input,
    from: input?.from === undefined ? from : input.from,
  });
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new EmailError(provider, "invalid_message", undefined, String(field ?? "message"));
  }
  if (!result.data.text && !result.data.html)
    throw new EmailError(provider, "invalid_message", undefined, "text or html");
  const seen = new Set<string>();
  for (const field of ["to", "cc", "bcc"] as const) {
    for (const { email } of result.data[field] ?? []) {
      const key = email.toLowerCase();
      if (seen.has(key))
        throw new EmailError(
          provider,
          "invalid_message",
          undefined,
          `duplicate recipient in ${field}`,
        );
      seen.add(key);
    }
  }
  return result.data;
}
