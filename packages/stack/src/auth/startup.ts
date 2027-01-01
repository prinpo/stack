import type { AuthContext } from "better-auth";
import type { Elysia } from "elysia";

/** A native decorator carries the explicitly installed integration to Stack's pre-listen gate. */
export const authStartup = "__prinpoAuthStartup";
export async function validateApplicationAuth(app: { decorator: Record<string, unknown> }) {
  const validate = app.decorator[authStartup];
  if (typeof validate === "function") await validate();
}

/** Only the opt-in stack dev backend preload installs this hook. */
export const devAuth: {
  mount?: (routes: Elysia, context: Promise<Pick<AuthContext, "options">>) => void;
} = {};
