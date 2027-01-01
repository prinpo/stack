import type { EmailAddress, EmailMessage, PreparedEmail } from "./email/message";

import { EmailError } from "./email/errors";
import { prepareEmail } from "./email/message";

export { EmailError, type EmailErrorCode } from "./email/errors";
export type { EmailAddress, EmailAttachment, EmailMessage, PreparedEmail } from "./email/message";
export { postmark, resend, sendGrid } from "./email/http";
export { smtp } from "./email/smtp";

export interface EmailReceipt {
  /** Transport identifier, when available. */
  id?: string;
  /** SMTP can accept some recipients and reject others in the same send. */
  rejected?: string[];
}

export interface EmailAdapter<Provider extends string = string> {
  readonly provider: Provider;
  send(message: PreparedEmail, context: { signal: AbortSignal }): Promise<EmailReceipt>;
}

export type EmailResult<Provider extends string = string> = EmailReceipt & { provider: Provider };

export interface EmailSendOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface EmailClient<Provider extends string = string> {
  send(message: EmailMessage, options?: EmailSendOptions): Promise<EmailResult<Provider>>;
}

function duration(provider: string, value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647)
    throw new EmailError(provider, "configuration", undefined, "timeoutMs");
  return value;
}

export function createEmail<const Provider extends string>({
  adapter,
  from,
  timeoutMs = 10_000,
}: {
  adapter: EmailAdapter<Provider>;
  from: EmailAddress;
  timeoutMs?: number;
}): EmailClient<Provider> {
  const { provider } = adapter;
  duration(provider, timeoutMs);
  return {
    async send(input, options = {}) {
      const ms = duration(provider, options.timeoutMs ?? timeoutMs);
      const message = prepareEmail(input, from, provider);
      if (options.signal?.aborted) throw new EmailError(provider, "aborted");
      const controller = new AbortController();
      // Bound the caller's wait even if a custom adapter ignores cancellation.
      const cancelled = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
          once: true,
        });
      });
      const abort = () => controller.abort(new EmailError(provider, "aborted"));
      options.signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => controller.abort(new EmailError(provider, "timeout")), ms);
      try {
        const receipt = await Promise.race([
          adapter.send(message, { signal: controller.signal }),
          cancelled,
        ]);
        return { ...receipt, provider };
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (error instanceof EmailError) throw error;
        throw new EmailError(provider, "transport");
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

export function mailbox() {
  const messages: PreparedEmail[] = [];
  return {
    provider: "mailbox" as const,
    messages,
    async send(message: PreparedEmail) {
      messages.push(message);
      return { id: String(messages.length) };
    },
  };
}
