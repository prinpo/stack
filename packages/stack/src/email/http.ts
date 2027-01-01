import type { EmailAdapter, PreparedEmail } from "../email";
import type { EmailErrorCode } from "./errors";

import { EmailError } from "./errors";

type HttpOptions = {
  apiKey: string;
  /** Trusted replacement for fetch, e.g. a test double. Receives the API key. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

function httpError(status: number): EmailErrorCode {
  if (status === 401 || status === 403) return "authentication";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "unavailable";
  if (status >= 400) return "rejected";
  return "invalid_response";
}

function http<Provider extends string>(
  provider: Provider,
  url: string,
  { apiKey, fetch: request = fetch }: HttpOptions,
  payload: (message: PreparedEmail) => object,
): EmailAdapter<Provider> {
  if (typeof apiKey !== "string" || !/^[!-~]+$/.test(apiKey))
    throw new EmailError(provider, "configuration", undefined, "apiKey");
  const headers = new Headers({ Accept: "application/json", "Content-Type": "application/json" });
  if (provider === "postmark") headers.set("X-Postmark-Server-Token", apiKey);
  else headers.set("Authorization", `Bearer ${apiKey}`);

  return {
    provider,
    async send(message, { signal }) {
      const response = await request(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload({ ...message, headers: messageHeaders(message) })),
        redirect: "error",
        signal,
      });
      const { status } = response;
      if (!response.ok || provider === "sendgrid") {
        // Once the status is conclusive, cleanup must not delay or change the result.
        void response.body?.cancel().catch(() => {});
        if (provider === "sendgrid" && status === 202)
          return { id: response.headers.get("X-Message-Id") ?? undefined };
        throw new EmailError(provider, httpError(status), status);
      }
      const data = await response.json().catch(() => undefined);
      if (provider === "postmark" && typeof data?.ErrorCode === "number" && data.ErrorCode !== 0)
        throw new EmailError(provider, "rejected", status);
      const id = provider === "postmark" ? data?.MessageID : data?.id;
      if (typeof id !== "string" || !id.trim() || (provider === "postmark" && data.ErrorCode !== 0))
        throw new EmailError(provider, "invalid_response", status);
      return { id };
    },
  };
}

function formatted({ name, email }: PreparedEmail["from"]) {
  return name ? `"${name.replace(/["\\]/g, "\\$&")}" <${email}>` : email;
}

function messageHeaders({ headers, messageId }: PreparedEmail) {
  return messageId ? { ...headers, "Message-ID": messageId } : headers;
}

export function resend(options: HttpOptions & { tags?: { name: string; value: string }[] }) {
  return http("resend", "https://api.resend.com/emails", options, (message) => ({
    from: formatted(message.from),
    to: message.to.map(formatted),
    cc: message.cc?.map(formatted),
    bcc: message.bcc?.map(formatted),
    reply_to: message.replyTo && formatted(message.replyTo),
    subject: message.subject,
    text: message.text,
    html: message.html,
    headers: message.headers,
    attachments: message.attachments?.map(({ filename, content, contentType, cid }) => ({
      filename,
      content: content.toString("base64"),
      content_type: contentType,
      content_id: cid,
    })),
    tags: options.tags,
  }));
}

export function postmark(options: HttpOptions & { messageStream?: string; tag?: string }) {
  return http("postmark", "https://api.postmarkapp.com/email", options, (message) => ({
    From: formatted(message.from),
    To: message.to.map(formatted).join(", "),
    Cc: message.cc?.map(formatted).join(", "),
    Bcc: message.bcc?.map(formatted).join(", "),
    ReplyTo: message.replyTo && formatted(message.replyTo),
    Subject: message.subject,
    TextBody: message.text,
    HtmlBody: message.html,
    Headers:
      message.headers && Object.entries(message.headers).map(([Name, Value]) => ({ Name, Value })),
    Attachments: message.attachments?.map(({ filename, content, contentType, cid }) => ({
      Name: filename,
      Content: content.toString("base64"),
      ContentType: contentType ?? "application/octet-stream",
      ContentID: cid && `cid:${cid}`,
    })),
    MessageStream: options.messageStream,
    Tag: options.tag,
  }));
}

export function sendGrid(options: HttpOptions & { categories?: string[]; region?: "us" | "eu" }) {
  const host = options.region === "eu" ? "api.eu.sendgrid.com" : "api.sendgrid.com";
  return http("sendgrid", `https://${host}/v3/mail/send`, options, (message) => ({
    from: message.from,
    personalizations: [{ to: message.to, cc: message.cc, bcc: message.bcc }],
    reply_to: message.replyTo,
    subject: message.subject,
    content: [
      ...(message.text ? [{ type: "text/plain", value: message.text }] : []),
      ...(message.html ? [{ type: "text/html", value: message.html }] : []),
    ],
    headers: message.headers,
    attachments: message.attachments?.map(({ filename, content, contentType, cid }) => ({
      filename,
      content: content.toString("base64"),
      type: contentType,
      disposition: cid ? "inline" : "attachment",
      content_id: cid,
    })),
    categories: options.categories,
  }));
}
