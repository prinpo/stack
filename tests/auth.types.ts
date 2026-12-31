import { expectTypeOf } from "vite-plus/test";

import { type DevAuthIdentities, betterAuth, createAuthHelpers } from "../src/auth";
import { organization } from "../src/auth/organization";
import { Elysia } from "../src/server";

const auth = betterAuth({
  user: { additionalFields: { plan: { type: "string", required: true } } },
  plugins: [
    organization({
      teams: { enabled: true },
      schema: {
        organization: { additionalFields: { billingId: { type: "string", required: true } } },
      },
    }),
  ],
});
// The wrapped native organization plugin retains optional upstream capabilities.
expectTypeOf(auth.api.createTeam).toBeFunction();
const helpers = createAuthHelpers(auth);
new Elysia().use(helpers.elysia()).get(
  "/typed",
  ({ user }) => {
    const plan: string = user.plan;
    // @ts-expect-error Native inferred custom fields are not erased to any.
    const invalid: number = user.plan;
    return { plan, invalid };
  },
  { auth: true },
);
export async function typedOrganization(request: Request) {
  const org = await helpers.getOrganizationBySlug(request, "example");
  if (org) {
    const billing: string = org.billingId;
    expectTypeOf(org.billingId).toEqualTypeOf<string>();
    return billing;
  }
}

export const identities = {
  seeded: { userId: "seeded-id" },
  async fresh(test) {
    const user = await test.saveUser(test.createUser());
    return { userId: user.id, session: { activeOrganizationId: "example" } };
  },
  // @ts-expect-error A role alone can't identify a user.
  invalid: { role: "admin" },
} satisfies DevAuthIdentities;
