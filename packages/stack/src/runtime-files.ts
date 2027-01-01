import { lstatSync } from "node:fs";
import { resolve } from "node:path";

// Check names both before expanding a pattern and after matching individual files.
const restricted =
  /^(?:node_modules|\.git|\.env(?:\..*)?|\.envrc|\.npmrc|\.netrc|\.yarnrc(?:\.yml)?|\.ssh|\.aws|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:env|pem|key|p12|pfx))$/i;

export function safeRuntimePath(path: string) {
  return (
    path.trim() === path &&
    !path.startsWith("!") &&
    !/[\\:\p{Cc}]/u.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && !restricted.test(part))
  );
}

export function safeServerPath(path: string) {
  return safeRuntimePath(path) && !/^(?:dist(?:\/|$)|index\.js$|tsconfig\.json$)/.test(path);
}

export function safeAssetPath(path: string) {
  return (
    safeServerPath(path) &&
    !/^src\/public(?:\/|$)/.test(path) &&
    !/(?:^|\/)(?:secrets?|credentials)(?:\/|\.|$)/i.test(path)
  );
}

/** Check every component, including the root, before reading or launching a file. */
export function runtimeFile(path: string, root = "") {
  if (!safeRuntimePath(path)) throw new Error(`Unsafe runtime path: ${path}`);
  const file = resolve(root, path);
  let current = process.cwd();
  for (const part of (root ? `${root}/${path}` : path).split("/")) {
    current = resolve(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) throw new Error(`Missing runtime file: ${file}`);
    if (stat.isSymbolicLink()) throw new Error(`Symlink in runtime path: ${current}`);
    if (current === file ? !stat.isFile() : !stat.isDirectory())
      throw new Error(`Invalid runtime file: ${file}`);
  }
  return file;
}
