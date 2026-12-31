import type { NodemailerError, SMTPTransportOptions } from "nodemailer";

import type { EmailAdapter, PreparedEmail } from "../email";
import type { EmailErrorCode } from "./errors";

import { EmailError } from "./errors";

function address({ name, email }: PreparedEmail["from"]) {
  return { name: name ?? "", address: email };
}

function smtpError({ code, responseCode }: NodemailerError): EmailErrorCode {
  if (code === "ETIMEDOUT") return "timeout";
  if (code === "EAUTH" || code === "ENOAUTH" || code === "EOAUTH2") return "authentication";
  if (responseCode && responseCode >= 500) return "rejected";
  if (responseCode && responseCode >= 400) return "unavailable";
  return "transport";
}

export function smtp(
  options: SMTPTransportOptions & { host: string; pool?: false },
): EmailAdapter<"smtp"> {
  if (!options.host?.trim()) throw new EmailError("smtp", "configuration", undefined, "host");
  return {
    provider: "smtp",
    async send(message, { signal }) {
      const { createTransport } = await import("nodemailer");
      const transport = createTransport({
        ...options,
        requireTLS: options.requireTLS !== false,
        pool: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      try {
        const { messageId, rejected } = await transport.sendMail({
          signal,
          from: address(message.from),
          to: message.to.map(address),
          cc: message.cc?.map(address),
          bcc: message.bcc?.map(address),
          replyTo: message.replyTo && address(message.replyTo),
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: message.headers,
          attachments: message.attachments,
        });
        return { id: messageId, rejected };
      } catch (error) {
        const failure = error as NodemailerError;
        throw new EmailError("smtp", smtpError(failure), failure.responseCode);
      } finally {
        transport.close();
      }
    },
  };
}
