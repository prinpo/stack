import { z } from "zod/mini";

const structuredApiError = z.object({
  status: z.number(),
  value: z.object({
    status: z.number(),
    message: z.string(),
    data: z.optional(
      z.looseObject({
        code: z.optional(z.string()),
        why: z.optional(z.string()),
        fix: z.optional(z.string()),
        link: z.optional(z.string()),
      }),
    ),
  }),
});

export type StructuredApiError = z.infer<typeof structuredApiError>;

/** Validate the common envelope while retaining any endpoint-specific fields and literals. */
export function isStructuredApiError<E>(error: E): error is E & StructuredApiError {
  return structuredApiError.safeParse(error).success;
}
