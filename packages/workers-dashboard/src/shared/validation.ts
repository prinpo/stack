import { z } from "zod";

import { maxPages, ranges } from "./limits";
import { operations } from "./operations";
import { states } from "./queries";

const jobId = z
  .string()
  .min(1)
  .refine(
    (id) => Buffer.byteLength(id) <= 512 && (!id.includes(":") || id.split(":").length === 3),
  );

export const snapshotQuery = z
  .object({
    queue: z.coerce.number().int().nonnegative().default(0),
    scope: z.string().length(64).optional(),
    page: z.coerce.number().int().min(0).lt(maxPages).default(0),
    range: z.enum(ranges).default("1h"),
    id: jobId.optional(),
    state: z.enum(states).optional(),
    holds: z.literal("1").optional(),
    start: z.coerce.number().int().positive().optional(),
  })
  .refine(
    ({ holds, state, page, start }) =>
      (!holds || state === "delayed") &&
      (!page || !!state) &&
      (start === undefined ||
        ((state === "completed" || state === "failed") && start <= Date.now())),
  );
export type Selection = z.output<typeof snapshotQuery>;

export const actionBody = z.strictObject({
  queue: z.int().nonnegative(),
  id: jobId,
  name: z.string(),
  created: z.int(),
  state: z.enum(states),
  held: z.boolean(),
  operation: z.enum(operations),
  input: z.string().optional(),
  version: z.string().optional(),
  minutes: z.int().min(1).max(525600).optional(),
});
export type Action = z.output<typeof actionBody>;
