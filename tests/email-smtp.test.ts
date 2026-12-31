import { createEmail, smtp } from "@prinpo/stack/email";
import { expect, test } from "vite-plus/test";

import { inbox } from "./test-utils/smtp";

const from = "sender@example.test";
const mail = { to: "one@example.test", subject: "Invoice", text: "ready" };

test("SMTP sends real MIME, hides Bcc, and reports partially rejected recipients", async () => {
  const server = await inbox();
  try {
    const auth = { user: "local", pass: "synthetic" };
    const client = createEmail({ from, adapter: smtp({ ...server.options, auth }) });
    const content = Buffer.from([0, 255]);
    const pending = client.send({
      ...mail,
      cc: "reject@example.test",
      bcc: "private@example.test",
      replyTo: { name: "Team", email: "hello@example.test" },
      html: "<b>ready</b>",
      headers: { "X-Test": "invoice" },
      attachments: [{ filename: "data.bin", content }],
    });
    content.fill(0);
    const result = await pending;
    expect(result).toMatchObject({
      provider: "smtp",
      id: expect.any(String),
      rejected: ["reject@example.test"],
    });
    expect(server.commands).toContain(
      "AUTH PLAIN " + Buffer.from("\0local\0synthetic").toString("base64"),
    );
    expect(server.commands).toContain("MAIL FROM:<sender@example.test>");
    expect(server.commands).toContain("RCPT TO:<private@example.test>");
    const body = server.data.join("\n");
    expect(body).not.toContain("private@example.test");
    for (const value of [
      "X-Test: invoice",
      "Reply-To: Team <hello@example.test>",
      "Subject: Invoice",
      "multipart/alternative",
      "<b>ready</b>",
      "data.bin",
      "AP8=",
    ])
      expect(body).toContain(value);
  } finally {
    await server.close();
  }
});

test("SMTP fails closed without STARTTLS, sanitizes rejections and aborts stalled connections", async () => {
  const server = await inbox();
  try {
    const { host, port } = server.options;
    for (const settings of [{}, { requireTLS: undefined }]) {
      const secure = createEmail({
        from,
        adapter: smtp({ host, port, auth: { user: "local", pass: "synthetic" }, ...settings }),
      });
      await expect(secure.send(mail)).rejects.toMatchObject({ provider: "smtp" });
    }
    expect(server.commands.some((command) => command.startsWith("AUTH"))).toBe(false);
    expect(server.commands.filter((command) => command === "STARTTLS")).toHaveLength(2);
    expect(server.commands).not.toContain("DATA");
    const client = createEmail({ from, adapter: smtp(server.options) });
    await expect(client.send({ ...mail, to: "reject@example.test" })).rejects.toMatchObject({
      provider: "smtp",
      code: "rejected",
      status: 550,
      message: expect.not.stringContaining("private"),
    });
    await expect(
      client.send({ ...mail, to: "slow@example.test" }, { timeoutMs: 200 }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(server.commands).toContain("RCPT TO:<slow@example.test>");
    await expect.poll(() => server.sockets.size).toBe(0);
  } finally {
    await server.close();
  }
});
