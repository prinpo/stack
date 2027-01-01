import { z } from "zod";

import { safeAssetPath, safeServerPath } from "../runtime-files";

const composePolicy = z.enum(["managed", "start-only", "external"]);
const databasePolicy = z.union([
  z.enum(["managed", "external"]),
  z.strictObject({ dev: z.enum(["migrate", "manual"]) }),
]);
const scriptName = z.string().regex(/\S/, "Expected a package.json script name");
const commandScripts = z.strictObject({ pre: scriptName.optional(), post: scriptName.optional() });
const startupScripts = z.strictObject({
  pre: z.string().regex(/\S/, "Expected a package script or standalone entry name").optional(),
});
const entryName = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "Invalid standalone entry name");
const entryPath = z
  .string()
  .refine(
    (path) =>
      safeServerPath(path) &&
      !/[*?{}[\]]|\.d\.[cm]?ts$/.test(path) &&
      /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path),
    "Expected a safe application-relative JavaScript or TypeScript file",
  );
const assetPattern = z
  .string()
  .refine(safeAssetPath, "Expected a safe application-relative private asset path or glob");
const dependencyName = z
  .string()
  .regex(
    /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/,
    "Expected a package name without a version or subpath",
  );
const standalone = z.strictObject({
  entries: z.record(entryName, entryPath).optional(),
  assets: z.array(assetPattern).optional(),
  dependencies: z.array(dependencyName).optional(),
});
const dashboardPolicy = z.union([
  z.boolean(),
  z.strictObject({ actions: z.boolean().optional(), payloads: z.boolean().optional() }),
]);

const keys = z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional();
export const stackConfigSchema = z.strictObject({
  prerender: z.boolean().optional(),
  standalone: standalone.optional(),
  devEnv: z.strictObject({ compose: keys, scripts: keys }).optional(),
  compose: z
    .strictObject({ dev: composePolicy.optional(), preview: composePolicy.optional() })
    .optional(),
  database: databasePolicy.optional(),
  jobsDashboard: z
    .strictObject({ dev: dashboardPolicy.optional(), preview: dashboardPolicy.optional() })
    .optional(),
  scripts: z
    .strictObject({
      dev: commandScripts.optional(),
      preview: commandScripts.optional(),
      build: commandScripts.optional(),
      start: startupScripts.optional(),
      worker: startupScripts.optional(),
    })
    .optional(),
});

export type StackConfig = z.infer<typeof stackConfigSchema>;
export type ComposePolicy = z.infer<typeof composePolicy>;
export type DatabasePolicy = z.infer<typeof databasePolicy>;

export function parseStackConfig(value: unknown, source: string): StackConfig {
  const result = stackConfigSchema.safeParse(value);
  if (result.success) return result.data;
  const details = result.error.issues.map(({ path, message }) =>
    path.length ? `${path.join(".")}: ${message}` : message,
  );
  throw new Error(`Invalid Stack configuration in ${source}:\n${details.join("\n")}`);
}
