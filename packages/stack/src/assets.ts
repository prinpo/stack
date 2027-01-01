import { readFile } from "node:fs/promises";

import { readBuildManifest } from "./build-manifest";
import { readStackConfig } from "./config/load";
import { runtimeFile, safeAssetPath } from "./runtime-files";

/** Read bytes relative to src/public in source or dist/client in a built command. */
export async function readPublicAsset(path: string) {
  if (path.split("/").some((part) => part.startsWith(".") && part !== ".well-known"))
    throw new Error(`Unsafe public asset path: ${path}`);
  return readFile(
    runtimeFile(path, process.env._STACK_DATABASE_BUILT === "1" ? "dist/client" : "src/public"),
  );
}

/** Read bytes from a declared private asset, preserving its application-relative path. */
export async function readServerAsset(path: string) {
  if (!safeAssetPath(path)) throw new Error(`Unsafe server asset path: ${path}`);
  const built = process.env._STACK_DATABASE_BUILT === "1";
  const { config } = built ? readBuildManifest() : await readStackConfig();
  if (!config.standalone?.assets?.some((pattern) => new Bun.Glob(pattern).match(path)))
    throw new Error(`Server asset is not declared in standalone.assets: ${path}`);
  return readFile(runtimeFile(path, built ? "dist/server" : ""));
}
