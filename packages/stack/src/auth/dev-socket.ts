import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";

export const devAuthFile = "auth.dev.ts";

/** Short enough for Unix sockets even in a deeply nested workspace. Keep it outside Vite's root. */
export function loginSocket() {
  const uid = process.getuid!();
  const app = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 32);
  const dir = `/tmp/prinpo-auth-${uid}`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error(`Expected a private login directory owned by the current user at ${dir}`);
  return `${dir}/${app}.sock`;
}
