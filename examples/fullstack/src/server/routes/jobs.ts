import { formBody } from "@prinpo/stack/forms/elysia";
import { Elysia } from "@prinpo/stack/server";

import { formatMessageInput, saveMessageInput } from "../../validation/messages";
import { setupPlugin } from "../plugins/setup";

export const jobRoutes = new Elysia()
  .use(setupPlugin)
  .post(
    "/api/jobs/format",
    ({ body, jobs }) => jobs.utilities.run.formatMessage(body, { timeoutMs: 5000 }),
    formBody(formatMessageInput, ["text"]),
  )
  .post(
    "/api/jobs/format/queued",
    async ({ body, jobs }) => {
      const job = await jobs.utilities.add.formatMessage(body);
      return { id: job.id };
    },
    formBody(formatMessageInput, ["text"]),
  )
  .get("/api/jobs/format/:id", async ({ params, jobs, apiError }) => {
    const job = await jobs.utilities.inspect.formatMessage(params.id);
    if (job.state === "missing")
      return apiError(404, {
        message: "Job not found",
        code: "JOB_NOT_FOUND",
        data: { jobId: params.id },
      });
    return job;
  })
  .post(
    "/api/jobs/messages",
    async ({ body, jobs }) => {
      const job = await jobs.utilities.add.saveMessage(body, {
        jobId: `message-${body.operationId}`,
      });
      return { id: job.id, operationId: body.operationId };
    },
    formBody(saveMessageInput, ["text"]),
  );
