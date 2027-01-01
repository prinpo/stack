// Excerpts from the fullstack example at the pinned release, wrapped to fit the demo.
export const steps = [
  {
    name: "Route",
    detail: "POST /api/jobs/format",
    description:
      "Elysia validates the request with the same schema the form uses. Empty messages stop here.",
    guide: "backend",
    file: "routes/jobs.ts",
    code: `.post(
  "/api/jobs/format",
  ({ body, jobs }) =>
    jobs.utilities.run.formatMessage(body, { timeoutMs: 5000 }),
  formBody(formatMessageInput, ["text"]),
)`,
  },
  {
    name: "Queue",
    detail: "utilities",
    description:
      "The utilities queue registers formatMessage. The route waits up to five seconds for the worker’s result.",
    guide: "jobs",
    file: "jobs/queues/utilities/index.ts",
    code: `export default defineQueue("utilities", {
  jobs: { formatMessage, saveMessage },
  worker: { concurrency: ENV.JOBS_CONCURRENCY },
  options: {
    defaultJobOptions: {
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    },
  },
});`,
  },
  {
    name: "Worker",
    detail: "formatMessage",
    description:
      "The worker reports progress, uppercases the trimmed text and returns its original length to the route.",
    guide: "jobs#progress",
    file: "jobs/queues/utilities/format-message.ts",
    code: `export const formatMessage = appJob({
  input: formatMessageInput,
  phases: ["formatting"],
  handler: async (job) => {
    await job.updateProgress({ phase: "formatting", percent: 100 });
    return {
      text: job.data.text.toUpperCase(),
      length: job.data.text.length,
    };
  },
});`,
  },
];
