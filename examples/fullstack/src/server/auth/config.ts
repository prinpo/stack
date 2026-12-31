import type { BetterAuthOptions } from "@prinpo/stack/auth";
import type { EmailClient } from "@prinpo/stack/email";

import { sendResetPassword, sendVerificationEmail } from "@prinpo/stack/auth";
import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle";
import { emailOTP, lastLoginMethod, magicLink } from "@prinpo/stack/auth/plugins";
import { organization } from "@prinpo/stack/auth/plugins/organization";

type AuthDelivery = {
  baseURL: string;
  email: EmailClient;
};

export function createAuthOptions(delivery?: AuthDelivery) {
  async function send(to: string, subject: string, text: string) {
    await delivery?.email.send({ to, subject, text });
  }

  return {
    database: drizzleAdapter({}, { provider: "sqlite" }),
    emailAndPassword: {
      enabled: true,
      sendResetPassword: sendResetPassword(
        delivery && (({ user, url }) => send(user.email, "Reset your password", url)),
      ),
    },
    emailVerification: {
      sendVerificationEmail: sendVerificationEmail(
        delivery && (({ user, url }) => send(user.email, "Verify your email", url)),
      ),
    },
    plugins: [
      emailOTP({
        sendVerificationOTP:
          delivery && (({ email, otp }) => send(email, "Your verification code", otp)),
      }),
      magicLink({
        sendMagicLink: delivery && (({ email, url }) => send(email, "Sign in", url)),
      }),
      organization({
        sendInvitationEmail:
          delivery &&
          (({ email, id }) => {
            const url = new URL("/invitation", delivery.baseURL);
            url.searchParams.set("id", id);
            return send(email, "Organization invitation", url.href);
          }),
      }),
      lastLoginMethod(),
    ],
  } satisfies BetterAuthOptions;
}

// Offline schema generation uses the same options without runtime credentials.
export const authOptions = createAuthOptions();
