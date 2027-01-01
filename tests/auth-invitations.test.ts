import { betterAuth, createAuthHelpers } from "@prinpo/stack/auth";
import { createAuthEndpoint } from "@prinpo/stack/auth/api";
import { getSessionCookie } from "@prinpo/stack/auth/cookies";
import { type OrganizationOptions, organization } from "@prinpo/stack/auth/plugins";
import { google } from "@prinpo/stack/auth/social-providers";
import { afterEach, expect, test, vi } from "vite-plus/test";

afterEach(() => vi.unstubAllEnvs());

const baseURL = "https://example.test";
const secret = "a-strong-production-test-secret-more-than-32-chars";

test("server plugin entry points forward native helpers unchanged", async () => {
  expect(createAuthEndpoint).toBe((await import("better-auth/api")).createAuthEndpoint);
  expect(getSessionCookie).toBe((await import("better-auth/cookies")).getSessionCookie);
  expect(google).toBe((await import("better-auth/social-providers")).google);
});

async function setup(options: OrganizationOptions) {
  vi.stubEnv("NODE_ENV", "production");
  const auth = betterAuth({
    baseURL,
    secret,
    emailAndPassword: { enabled: true },
    plugins: [organization({ ...options, teams: { enabled: true } })],
  });
  await createAuthHelpers(auth).validate();
  const response = await auth.api.signUpEmail({
    body: { name: "Ada", email: "ada@example.test", password: "correct-horse-battery" },
    asResponse: true,
  });
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const headers = new Headers({ cookie, origin: baseURL, "content-type": "application/json" });
  const org = await auth.api.createOrganization({
    headers,
    body: { name: "Stack", slug: "stack" },
  });
  if (!org) throw new Error("Missing test organization");
  const body = { organizationId: org.id, email: "guest@example.test", role: "member" as const };
  return { auth, headers, body };
}

test("disabled invitations prevent writes and delivery on both entry points, keeping teams and members", async () => {
  const sendInvitationEmail = vi.fn(async () => {});
  const afterCreateOrganization = vi.fn(async () => {});
  const beforeCreateInvitation = vi.fn(async () => {});
  const { auth, headers, body } = await setup({
    invitations: false,
    sendInvitationEmail,
    organizationHooks: { afterCreateOrganization, beforeCreateInvitation },
  });
  expect(auth.options.plugins[0].options.sendInvitationEmail).toBe(sendInvitationEmail);
  expect(afterCreateOrganization).toHaveBeenCalledOnce();
  const { organizationId } = body;
  await expect(auth.api.createInvitation({ headers, body })).rejects.toMatchObject({
    status: "FORBIDDEN",
    body: { code: "INVITATIONS_DISABLED" },
  });
  const response = await auth.handler(
    new Request(baseURL + "/api/auth/organization/invite-member", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "INVITATIONS_DISABLED" });
  expect(await auth.api.listInvitations({ headers, query: { organizationId } })).toEqual([]);
  expect(await auth.api.listMembers({ headers, query: { organizationId } })).toMatchObject({
    total: 1,
  });
  expect(
    await auth.api.createTeam({ headers, body: { name: "Ops", organizationId } }),
  ).toMatchObject({ name: "Ops" });
  expect(sendInvitationEmail).not.toHaveBeenCalled();
  expect(beforeCreateInvitation).not.toHaveBeenCalled();
});

test("disabled resends leave a previously issued invitation untouched", async () => {
  const sendInvitationEmail = vi.fn(async () => {});
  const { auth, headers, body } = await setup({ invitations: false, sendInvitationEmail });
  const { adapter } = await auth.$context;
  const expiresAt = new Date(Date.now() + 60_000);
  const session = await auth.api.getSession({ headers });
  await adapter.create({
    model: "invitation",
    data: {
      ...body,
      status: "pending",
      inviterId: session!.user.id,
      createdAt: new Date(),
      expiresAt,
    },
  });
  await expect(
    auth.api.createInvitation({ headers, body: { ...body, resend: true } }),
  ).rejects.toMatchObject({
    body: { code: "INVITATIONS_DISABLED" },
  });
  expect(
    await auth.api.listInvitations({ headers, query: { organizationId: body.organizationId } }),
  ).toMatchObject([{ expiresAt }]);
  expect(sendInvitationEmail).not.toHaveBeenCalled();
});

test("production requires an invitation sender unless explicitly disabled", async () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const plugin of [organization(), organization({ invitations: true })]) {
    const auth = betterAuth({ baseURL, secret, plugins: [plugin] });
    await expect(createAuthHelpers(auth).validate()).rejects.toThrow("Auth invitation requires");
  }
  const auth = betterAuth({ baseURL, secret, plugins: [organization({ invitations: false })] });
  await expect(createAuthHelpers(auth).validate()).resolves.toBeUndefined();
});

test("enabled invitations reach the sender with the persisted native invitation", async () => {
  const sendInvitationEmail = vi.fn(async () => {});
  const { auth, headers, body } = await setup({ invitations: true, sendInvitationEmail });
  const invitation = await auth.api.createInvitation({ headers, body });
  expect(sendInvitationEmail).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      email: body.email,
      id: invitation.id,
      invitation: expect.objectContaining({ id: invitation.id }),
    }),
    undefined,
  );
});
