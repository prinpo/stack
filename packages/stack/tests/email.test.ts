import type { EmailAdapter, EmailMessage } from "@prinpo/stack/email";

import {
  EmailError,
  createEmail,
  mailbox,
  postmark,
  resend,
  sendGrid,
  smtp,
} from "@prinpo/stack/email";
import { expect, expectTypeOf, test, vi } from "vite-plus/test";

const from = { name: "Team, Inc.", email: "hello@example.test" };
const message = {
  to: ["one@example.test", { name: "Two", email: "two@example.test" }],
  cc: "copy@example.test",
  bcc: "private@example.test",
  replyTo: "reply@example.test",
  subject: "Invoice",
  text: "Ready",
  html: "<b>Ready</b>",
  headers: { "X-Invoice": "123" },
  attachments: [
    {
      filename: "data.bin",
      content: new Uint8Array([0, 255]),
      contentType: "application/octet-stream",
    },
  ],
} as const satisfies EmailMessage;

test("mailboxes are isolated and record snapshots with normalized addresses", async () => {
  const box = mailbox();
  const client = createEmail({ adapter: box, from });
  const result = await client.send(message);
  expectTypeOf(result.provider).toEqualTypeOf<"mailbox">();
  expect(result).toEqual({ provider: "mailbox", id: "1" });
  expect(box.messages[0]).toMatchObject({
    from,
    to: [{ email: message.to[0] }, message.to[1]],
    replyTo: { email: message.replyTo },
    attachments: [{ ...message.attachments[0], content: Buffer.from([0, 255]) }],
  });
  expect(box.messages[0].attachments?.[0].content).not.toBe(message.attachments[0].content);
  await client.send({
    from: "override@example.test",
    to: from,
    subject: "HTML",
    html: "<p>Hi</p>",
  });
  expect(box.messages[1].from.email).toBe("override@example.test");
  expect(mailbox().messages).toEqual([]);
});

test("rejects invalid messages before dispatch, including untyped calls", async () => {
  const box = mailbox();
  const client = createEmail({ adapter: box, from });
  // @ts-expect-error a body is required
  await expect(client.send({ to: from, subject: "Missing body" })).rejects.toMatchObject({
    field: "text or html",
  });
  for (const invalid of [
    { to: [] },
    { to: "other@example.test, attacker@example.test" },
    { from: { email: from.email, name: "Two\nBcc: extra@example.test" } },
    { subject: "Hello\r\nBcc: extra@example.test" },
    { headers: { "X-Test": "ok\r\nBad: oops" } },
    { headers: { Bcc: "extra@example.test" } },
    { attachments: [{ filename: "unsafe", path: "file:///sensitive" }] },
    { html: { href: "https://example.test/" } },
  ]) {
    await expect(client.send({ ...message, ...invalid } as EmailMessage)).rejects.toMatchObject({
      code: "invalid_message",
      provider: "mailbox",
    });
  }
  expect(box.messages).toEqual([]);
});

test("all adapters reject repeated recipients and empty attachment bytes before sending", async () => {
  const request = vi.fn(async () => Response.json({ id: "unused" }));
  const box = mailbox();
  for (const adapter of [box, sendGrid({ apiKey: "test", fetch: request })]) {
    const client = createEmail({ adapter, from });
    await expect(client.send({ ...message, bcc: "ONE@example.test" })).rejects.toMatchObject({
      code: "invalid_message",
      field: "duplicate recipient in bcc",
    });
    await expect(
      client.send({ ...message, attachments: [{ filename: "empty", content: new Uint8Array() }] }),
    ).rejects.toMatchObject({
      code: "invalid_message",
      field: "attachments",
    });
  }
  expect(request).not.toHaveBeenCalled();
  expect(box.messages).toEqual([]);
});

test("bounds even an uncooperative custom transport and propagates sanitized cancellation", async () => {
  const signals: AbortSignal[] = [];
  const adapter: EmailAdapter = {
    provider: "internal",
    send(_email, { signal }) {
      signals.push(signal);
      return new Promise(() => {});
    },
  };
  const client = createEmail({ adapter, from, timeoutMs: 1000 });
  await expect(client.send(message, { timeoutMs: 5 })).rejects.toMatchObject({ code: "timeout" });
  const controller = new AbortController();
  const pending = client.send(message, { signal: controller.signal });
  controller.abort(new Error("sensitive"));
  await expect(pending).rejects.toMatchObject({ code: "aborted" });
  await expect(client.send(message, { signal: controller.signal })).rejects.toMatchObject({
    code: "aborted",
  });
  expect(signals).toHaveLength(2);
  for (const signal of signals) {
    expect(signal.aborted).toBe(true);
    expect(String(signal.reason)).not.toContain("sensitive");
  }
  expect(() => createEmail({ adapter, from, timeoutMs: Infinity })).toThrow(EmailError);
  await expect(client.send(message, { timeoutMs: 0 })).rejects.toMatchObject({
    code: "configuration",
  });
});

test("provider configuration fails early without disclosing invalid values", () => {
  expect(() => smtp({ host: "" })).toThrow(EmailError);
  for (const adapter of [resend, postmark, sendGrid]) {
    expect(() => adapter({ apiKey: "" })).toThrow(EmailError);
    expect(() => adapter({ apiKey: "sensitive\r\nvalue" })).toThrow(/apiKey/);
  }
});

const apiKey = "synthetic-token";
function mockHttp(response: Response) {
  const request = vi.fn(async (_url: string, _init: RequestInit) => response);
  return {
    options: { apiKey, fetch: request },
    payload(url: string, postmark = false) {
      expect(request).toHaveBeenCalledTimes(1);
      const [destination, init] = request.mock.calls[0];
      expect(destination).toBe(url);
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        signal: expect.any(AbortSignal),
      });
      const headers = new Headers(init.headers);
      expect(headers.get("Content-Type")).toBe("application/json");
      expect(headers.get("Authorization")).toBe(postmark ? null : "Bearer " + apiKey);
      expect(headers.get("X-Postmark-Server-Token")).toBe(postmark ? apiKey : null);
      expect(init.body).not.toContain(apiKey);
      if (typeof init.body !== "string") throw new Error("Missing JSON body");
      return JSON.parse(init.body);
    },
  };
}

test("Resend uses the REST field names and JSON response ID", async () => {
  const mock = mockHttp(Response.json({ id: "re_123" }));
  const tags = [{ name: "kind", value: "invoice" }];
  const client = createEmail({ from, adapter: resend({ ...mock.options, tags }) });
  expect(await client.send(message)).toEqual({ provider: "resend", id: "re_123" });
  expect(mock.payload("https://api.resend.com/emails")).toEqual({
    from: '"Team, Inc." <hello@example.test>',
    to: [message.to[0], '"Two" <two@example.test>'],
    cc: [message.cc],
    bcc: [message.bcc],
    reply_to: message.replyTo,
    subject: message.subject,
    text: message.text,
    html: message.html,
    attachments: [
      { filename: "data.bin", content: "AP8=", content_type: "application/octet-stream" },
    ],
    headers: message.headers,
    tags,
  });
});

test("Postmark uses a server token, message stream and comma-separated mailboxes", async () => {
  const mock = mockHttp(Response.json({ MessageID: "pm_123", ErrorCode: 0 }));
  const client = createEmail({
    from,
    adapter: postmark({ ...mock.options, messageStream: "outbound" }),
  });
  expect(await client.send(message)).toEqual({ provider: "postmark", id: "pm_123" });
  expect(mock.payload("https://api.postmarkapp.com/email", true)).toEqual({
    From: '"Team, Inc." <hello@example.test>',
    To: 'one@example.test, "Two" <two@example.test>',
    Cc: message.cc,
    Bcc: message.bcc,
    ReplyTo: message.replyTo,
    Subject: message.subject,
    TextBody: message.text,
    HtmlBody: message.html,
    Attachments: [{ Name: "data.bin", Content: "AP8=", ContentType: "application/octet-stream" }],
    Headers: [{ Name: "X-Invoice", Value: "123" }],
    MessageStream: "outbound",
  });
});

test("SendGrid sends one personalization, plain text first, and reads the optional message ID", async () => {
  const mock = mockHttp(new Response(null, { status: 202, headers: { "X-Message-Id": "sg_123" } }));
  const client = createEmail({
    from,
    adapter: sendGrid({ ...mock.options, categories: ["billing"] }),
  });
  expect(await client.send(message)).toEqual({ provider: "sendgrid", id: "sg_123" });
  expect(mock.payload("https://api.sendgrid.com/v3/mail/send")).toEqual({
    from,
    personalizations: [
      {
        to: [{ email: message.to[0] }, message.to[1]],
        cc: [{ email: message.cc }],
        bcc: [{ email: message.bcc }],
      },
    ],
    reply_to: { email: message.replyTo },
    subject: message.subject,
    content: [
      { type: "text/plain", value: message.text },
      { type: "text/html", value: message.html },
    ],
    attachments: [
      {
        filename: "data.bin",
        content: "AP8=",
        type: "application/octet-stream",
        disposition: "attachment",
      },
    ],
    headers: message.headers,
    categories: ["billing"],
  });
  const eu = mockHttp(new Response(null, { status: 202 }));
  const result = await createEmail({
    from,
    adapter: sendGrid({ ...eu.options, region: "eu" }),
  }).send(message);
  expect(result.id).toBeUndefined();
  eu.payload("https://api.eu.sendgrid.com/v3/mail/send");
});

test.each([
  [401, "authentication"],
  [403, "authentication"],
  [422, "rejected"],
  [429, "rate_limit"],
  [503, "unavailable"],
  [504, "timeout"],
  [302, "invalid_response"],
] as const)("HTTP %i is sanitized and mapped to %s", async (status, code) => {
  for (const factory of [resend, postmark, sendGrid]) {
    const mock = mockHttp(new Response(apiKey, { status }));
    const adapter = factory(mock.options);
    const result = createEmail({ from, adapter }).send(message);
    await expect(result).rejects.toMatchObject({
      name: "EmailError",
      status,
      code,
      provider: adapter.provider,
    });
    await result.catch((error) => {
      expect(error.cause).toBeUndefined();
      expect(String(error) + JSON.stringify(error)).not.toContain(apiKey);
    });
  }
});

test("malformed success, Postmark rejection and network failures never appear as acceptance", async () => {
  for (const adapter of [
    resend(mockHttp(new Response("not JSON")).options),
    postmark(mockHttp(Response.json({ MessageID: "123" })).options),
    sendGrid(mockHttp(new Response(null, { status: 200 })).options),
  ]) {
    await expect(createEmail({ adapter, from }).send(message)).rejects.toMatchObject({
      code: "invalid_response",
    });
  }
  const rejected = postmark(mockHttp(Response.json({ ErrorCode: 300, Message: apiKey })).options);
  await expect(createEmail({ adapter: rejected, from }).send(message)).rejects.toMatchObject({
    code: "rejected",
  });
  const broken = resend({
    apiKey,
    fetch: async () => {
      throw new Error(apiKey);
    },
  });
  await expect(createEmail({ adapter: broken, from }).send(message)).rejects.toMatchObject({
    code: "transport",
    message: expect.not.stringContaining(apiKey),
  });
});

test("body cleanup cannot obscure confirmed HTTP acceptance or rate limits", async () => {
  for (const status of [202, 429]) {
    const body = new ReadableStream({
      cancel() {
        throw new Error("cleanup failed");
      },
    });
    const adapter = sendGrid(mockHttp(new Response(body, { status })).options);
    const result = createEmail({ adapter, from }).send(message);
    if (status === 202) await expect(result).resolves.toMatchObject({ provider: "sendgrid" });
    else await expect(result).rejects.toMatchObject({ status, code: "rate_limit" });
  }
});
