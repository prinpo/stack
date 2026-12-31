import { createEmail, mailbox, postmark, resend, sendGrid, smtp } from "@prinpo/stack/email";
import { once } from "node:events";
import { createServer } from "node:net";
import { expect, test, vi } from "vite-plus/test";

import { inbox } from "./test-utils/smtp";

const from = "sender@example.test";
const logo = {
  filename: "logo.png",
  content: new Uint8Array([0, 255]),
  contentType: "image/png",
  cid: "logo.1@example.test",
};
const mail = {
  to: "one@example.test",
  subject: "Receipt",
  text: "Thanks",
  html: '<img src="cid:logo.1@example.test">',
  messageId: "<invoice.1@example.test>",
  headers: { "X-Invoice": "1" },
  attachments: [logo],
};

test("SMTP URL hands decoded credentials, stable Message-ID and related MIME to Nodemailer", async () => {
  const server = await inbox();
  try {
    const url = new URL(`smtp://local%40test:pass%3A%2F%25@127.0.0.1:${server.options.port}/`);
    const client = createEmail({ from, adapter: smtp({ url, requireTLS: false }) });
    for (const messageId of [mail.messageId, "invoice.1@example.test"]) {
      await expect(client.send({ ...mail, messageId })).resolves.toMatchObject({
        id: mail.messageId,
      });
    }
    expect(server.commands).toContain(
      "AUTH PLAIN " + Buffer.from("\0local@test\0pass:/%").toString("base64"),
    );
    expect(
      server.data.filter((line) => /^message-id:/i.test(line)).map((line) => line.split(" ")[1]),
    ).toEqual([mail.messageId, mail.messageId]);
    const mime = server.data.join("\n");
    expect(mime).toContain("multipart/related");
    expect(mime).toMatch(/Content-ID: <logo\.1@example\.test>/i);
    expect(mime).toContain("Content-Disposition: inline");
    expect(mime).toContain("AP8=");
  } finally {
    await server.close();
  }
});

test("SMTP URL requires STARTTLS by default and classifies a failed TLS upgrade without sending credentials", async () => {
  const server = await inbox();
  try {
    const url = `smtp://local:secret@127.0.0.1:${server.options.port}`;
    const client = createEmail({ from, adapter: smtp(url) });
    await expect(client.send(mail)).rejects.toMatchObject({
      provider: "smtp",
      code: "transport",
      message: expect.not.stringContaining("secret"),
    });
    expect(server.commands).toContain("STARTTLS");
    expect(server.commands.some((line) => line.startsWith("AUTH"))).toBe(false);
  } finally {
    await server.close();
  }
});

test("SMTP URL configuration errors omit credentials and reject ambiguous transport options", () => {
  for (const url of [
    "invalid",
    "http://local:secret@example.test",
    "smtp://",
    "smtp://user@example.test",
    "smtp://local:%ZZ@example.test",
    "smtp://local:%0asecret@example.test",
    "smtp://example.test:0",
    "smtps://example.test:65536",
    "smtp://example.test/path",
    "smtp://example.test#secret",
    "smtp://example.test?ignoreTLS=true",
    "smtp://example.test?requireTLS=false",
    "smtps://example.test?tls.rejectUnauthorized=false",
  ]) {
    expect(() => smtp(url)).toThrow(
      expect.objectContaining({
        name: "EmailError",
        provider: "smtp",
        field: "url",
        code: "configuration",
        message: expect.not.stringContaining("secret"),
      }),
    );
  }
  expect(smtp(new URL("smtps://local:secret@example.test")).provider).toBe("smtp");
});

test("Message-ID, CID and metadata restrictions apply before transport", async () => {
  const box = mailbox();
  const client = createEmail({ from, adapter: box });
  for (const messageId of [
    "",
    "invoice",
    "<invoice@example.test",
    "a@b",
    "a..b@example.test",
    "abc@example.test\n",
    "<abc@example.test>\r\nBcc: other@example.test",
    "a@example.test b@example.test",
  ]) {
    await expect(client.send({ ...mail, messageId })).rejects.toMatchObject({
      code: "invalid_message",
      field: "messageId",
    });
  }
  for (const cid of ["", "cid:logo", "<logo>", "logo\r\n", "a b", "a@b@c", "a".repeat(255)]) {
    await expect(client.send({ ...mail, attachments: [{ ...logo, cid }] })).rejects.toMatchObject({
      code: "invalid_message",
      field: "attachments",
    });
  }
  await expect(client.send({ ...mail, html: undefined })).rejects.toMatchObject({
    field: "attachments",
  });
  await expect(
    client.send({ ...mail, attachments: [logo, { ...logo, cid: logo.cid.toUpperCase() }] }),
  ).rejects.toMatchObject({ field: "attachments" });
  for (const name of [
    "message-ID",
    "Content-ID",
    "bcc",
    "X-SMTPAPI",
    "x-pm-message-stream",
    "X-SES-CONFIGURATION-SET",
    "X-Mailgun-Variables",
    "X-Header: value",
  ]) {
    await expect(client.send({ ...mail, headers: { [name]: "private" } })).rejects.toMatchObject({
      code: "invalid_message",
      field: "headers",
    });
  }
  for (const value of ["trailing\r\n", "one\u2028two", "\0text"]) {
    await expect(client.send({ ...mail, headers: { "X-Test": value } })).rejects.toMatchObject({
      field: "headers",
    });
  }
  await expect(
    client.send({ ...mail, headers: { "X-Test": "a", "x-test": "b" } }),
  ).rejects.toMatchObject({ field: "headers" });
  expect(box.messages).toHaveLength(0);
  await client.send({ ...mail, headers: { "List-Unsubscribe": "<mailto:stop@example.test>" } });
  expect(box.messages[0]).toMatchObject({
    messageId: mail.messageId,
    attachments: [{ cid: logo.cid }],
  });
});

test("HTTP adapters map Message-ID and inline attachment fields while preserving provider receipt IDs", async () => {
  for (const factory of [postmark, resend, sendGrid]) {
    const request = vi.fn(async (_url: string, _init: RequestInit) =>
      factory === sendGrid
        ? new Response(null, { status: 202, headers: { "X-Message-Id": "receipt" } })
        : Response.json({ id: "receipt", MessageID: "receipt", ErrorCode: 0 }),
    );
    const adapter = factory({ apiKey: "test", fetch: request });
    const result = await createEmail({ adapter, from }).send(mail);
    expect(result.id).toBe("receipt");
    const body = request.mock.calls[0][1].body;
    if (typeof body !== "string") throw new Error("Missing JSON body");
    const payload = JSON.parse(body);
    if (factory === postmark) {
      expect(payload.Headers).toEqual([
        { Name: "X-Invoice", Value: "1" },
        { Name: "Message-ID", Value: mail.messageId },
      ]);
      expect(payload.Attachments[0].ContentID).toBe("cid:" + logo.cid);
    } else {
      expect(payload.headers).toEqual({ ...mail.headers, "Message-ID": mail.messageId });
      expect(payload.attachments[0].content_id).toBe(logo.cid);
      if (factory === sendGrid) expect(payload.attachments[0].disposition).toBe("inline");
    }
  }
});

test.each([
  ["421 private service offline", "unavailable", 421],
  ["malformed private greeting", "invalid_response", undefined],
] as const)("SMTP classifies %s without exposing server text", async (greeting, code, status) => {
  const server = createServer((socket) => socket.end(greeting + "\r\n"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const info = server.address();
    if (!info || typeof info === "string") throw new Error("Missing SMTP port");
    const client = createEmail({ from, adapter: smtp(`smtp://127.0.0.1:${info.port}`) });
    await expect(client.send(mail)).rejects.toMatchObject({
      provider: "smtp",
      code,
      status,
      message: expect.not.stringContaining("private"),
    });
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("SMTP classifies a native authentication failure before sending", async () => {
  const server = await inbox();
  try {
    const client = createEmail({
      from,
      adapter: smtp({
        ...server.options,
        auth: { user: "local", pass: "secret", method: "INVALID" },
      }),
    });
    await expect(client.send(mail)).rejects.toMatchObject({
      provider: "smtp",
      code: "authentication",
      message: expect.not.stringContaining("secret"),
    });
    expect(server.commands).not.toContain("DATA");
  } finally {
    await server.close();
  }
});
