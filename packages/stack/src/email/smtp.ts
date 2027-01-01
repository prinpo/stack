import type { NodemailerError, SMTPTransportOptions } from "nodemailer";

import type { EmailAdapter, PreparedEmail } from "../email";
import type { EmailErrorCode } from "./errors";

import { EmailError } from "./errors";

function address({ name, email }: PreparedEmail["from"]) {
  return { name: name ?? "", address: email };
}

function smtpError({ code, responseCode, permanent }: NodemailerError): EmailErrorCode {
  if (code === "ECONFIG") return "configuration";
  if (code === "EABORT") return "aborted";
  if (code === "ETIMEDOUT") return "timeout";
  // Nodemailer also uses EPROTOCOL for a temporary 421 greeting.
  if (responseCode && responseCode >= 400 && responseCode < 500) return "unavailable";
  if (code === "EPROTOCOL") return "invalid_response";
  if (code === "ETLS" || code === "EREQUIRETLS") return "transport";
  if (code === "EAUTH" || code === "ENOAUTH" || code === "EOAUTH2") return "authentication";
  if (responseCode === 530 || responseCode === 535) return "authentication";
  if (responseCode && responseCode >= 500 && responseCode < 600)
    return permanent === false ? "unavailable" : "rejected";
  if (code === "EMAXRECIPIENTS" || code === "EENVELOPE") return "invalid_message";
  return "transport";
}

type HostOptions = SMTPTransportOptions & { host: string; pool?: false };
type UrlOptions = { url: string | URL; requireTLS?: boolean };

function smtpOptions(input: HostOptions | UrlOptions | string | URL): SMTPTransportOptions {
  if (typeof input === "string" || input instanceof URL) return smtpOptions({ url: input });
  if (!input || typeof input !== "object" || "host" in input) {
    if (typeof input?.host !== "string" || !input.host.trim() || input.url !== undefined)
      throw new EmailError("smtp", "configuration", undefined, "host");
    return input;
  }
  // Extract only connection details. Never pass URL options through to Nodemailer
  // or include its credentials in parsing errors.
  try {
    if (Object.keys(input).some((key) => key !== "url" && key !== "requireTLS")) throw new Error();
    const raw = String(input.url);
    if (!/^smtps?:\/\/[^\s/?#\\]+\/?$/i.test(raw) || /:\/?$/.test(raw)) throw new Error();
    const url = new URL(raw);
    if (!url.hostname || url.hostname.includes("%") || url.port === "0") throw new Error();
    const user = decodeURIComponent(url.username);
    const pass = decodeURIComponent(url.password);
    if ((raw.includes("@") && (!user || !pass)) || /\p{Cc}/u.test(user + pass)) throw new Error();
    const secure = url.protocol === "smtps:" || url.port === "465";
    return {
      host: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port ? Number(url.port) : secure ? 465 : 587,
      secure,
      requireTLS: input.requireTLS,
      auth: user ? { user, pass } : undefined,
    };
  } catch {
    throw new EmailError("smtp", "configuration", undefined, "url");
  }
}

export function smtp(input: HostOptions | UrlOptions | string | URL): EmailAdapter<"smtp"> {
  const options = smtpOptions(input);
  return {
    provider: "smtp",
    async send(message, { signal }) {
      const { createTransport } = await import("nodemailer");
      let transport;
      try {
        transport = createTransport({
          ...options,
          requireTLS: options.requireTLS !== false,
          pool: false,
          disableFileAccess: true,
          disableUrlAccess: true,
        });
        const { messageId, rejected } = await transport.sendMail({
          signal,
          from: address(message.from),
          to: message.to.map(address),
          cc: message.cc?.map(address),
          bcc: message.bcc?.map(address),
          replyTo: message.replyTo && address(message.replyTo),
          messageId: message.messageId,
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: message.headers,
          attachments: message.attachments?.map((attachment) =>
            attachment.cid ? { ...attachment, contentDisposition: "inline" } : attachment,
          ),
        });
        return { id: messageId, rejected };
      } catch (error) {
        const failure = error as NodemailerError;
        throw new EmailError("smtp", smtpError(failure), failure.responseCode);
      } finally {
        transport?.close();
      }
    },
  };
}
