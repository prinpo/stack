import type { TestAuthOptions, TestHelpers } from "better-auth/plugins";

export * from "better-auth";
export {
  authDelivery,
  sendResetPassword,
  sendVerificationEmail,
  validateAuthDelivery,
} from "./auth/delivery";
export { createAuthHelpers } from "./auth/helpers";

/** Test users available to stack auth login through the application’s auth.dev.ts. */
export type DevAuthIdentities = Record<
  string,
  TestAuthOptions | ((test: TestHelpers) => TestAuthOptions | Promise<TestAuthOptions>)
>;
