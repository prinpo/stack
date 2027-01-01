import type { BetterAuthPlugin } from "better-auth";

import { APIError, createAuthMiddleware } from "better-auth/api";
import {
  type OrganizationOptions as NativeOrganizationOptions,
  type OrganizationPlugin,
  organization as nativeOrganization,
} from "better-auth/plugins/organization";

import { authDelivery } from "./delivery";

export * from "better-auth/plugins/organization";

export type OrganizationOptions = NativeOrganizationOptions & {
  /** Disable invitation creation and resends, including development delivery. */
  invitations?: boolean;
};

export function sendInvitationEmail(sender?: OrganizationOptions["sendInvitationEmail"]) {
  return authDelivery("invitation", sender);
}

export function organization<O extends OrganizationOptions = OrganizationOptions>(
  options?: O,
): OrganizationPlugin<O>;
export function organization(options: OrganizationOptions = {}) {
  if (options.invitations !== false) {
    const send = sendInvitationEmail(options.sendInvitationEmail);
    return {
      ...nativeOrganization({ ...options, sendInvitationEmail: send }),
      stackDelivery: [send],
    };
  }

  // Resends update existing invitations before the native beforeCreateInvitation hook.
  // The endpoint's before hook runs for both auth.api and the HTTP router.
  const plugin = nativeOrganization(options);
  const { hooks }: BetterAuthPlugin = plugin;
  return {
    ...plugin,
    hooks: {
      ...hooks,
      before: [
        {
          matcher: ({ path }: { path?: string }) => path === plugin.endpoints.createInvitation.path,
          handler: createAuthMiddleware(async () => {
            throw new APIError("FORBIDDEN", {
              code: "INVITATIONS_DISABLED",
              message: "Organization invitations are disabled.",
            });
          }),
        },
        ...(hooks?.before ?? []),
      ],
    },
  };
}
