import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

import { readPages } from "../static/manifest";
import { frontendArguments, frontendEnvironment } from "./frontend";
import { outputs } from "./project";
import { runBunStatus } from "./tools";

export async function prerender(env: NodeJS.ProcessEnv) {
  await mkdir(".tanstack", { recursive: true });
  const directory = await mkdtemp(resolve(".tanstack/prerender-"));
  try {
    const status = await runBunStatus(
      [...frontendArguments("build"), "--outDir", directory, "--ssr"],
      {
        ...frontendEnvironment(env),
        _STACK_STATIC_RENDERER: join(import.meta.dir, "../static/render.tsx"),
      },
      "inherit",
      "frontend",
    );
    if (status)
      throw new Error(
        "Static renderer build failed. Check the stack() Vite preset and src/site.ts.",
      );
    const result = await runBunStatus(
      [
        "--config=/dev/null",
        "--no-install",
        join(import.meta.dir, "render-pages.ts"),
        directory,
        resolve(outputs.client),
      ],
      { NODE_ENV: "production", TZ: "UTC", SOURCE_DATE_EPOCH: env.SOURCE_DATE_EPOCH },
      "inherit",
      "frontend",
    );
    if (result)
      throw new Error(
        "Static generation failed. Use only public static ENV.KEY values while rendering.",
      );
    const pages = readPages(outputs.client, true)!;
    return {
      pages: [...pages.documents.keys()],
      redirects: Object.fromEntries(pages.redirects),
      spa: pages.spa,
    };
  } catch (error) {
    await rm(outputs.client, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
