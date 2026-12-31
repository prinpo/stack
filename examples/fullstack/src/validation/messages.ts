import { z } from "@prinpo/stack/forms/zod";

export const formatMessageInput = z.object({
  text: z.string().trim().min(1, "Enter a message.").max(1000, "Use at most 1,000 characters."),
});

export const saveMessageInput = z.object({ operationId: z.uuid(), text: z.string().trim().min(1) });
