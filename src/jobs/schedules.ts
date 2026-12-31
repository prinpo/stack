import { type Queue, type RepeatOptions, getNextMillis } from "bullmq";

import type { AnyJob, QueueDefinition, QueueSchedule } from "./types";

import { submissionOptions } from "./definitions";
import { serializeInput, validateInput } from "./validation";

function checkId(id: string) {
  if (typeof id !== "string" || !id.trim() || id.includes(":"))
    throw new TypeError("Schedule IDs must be nonempty strings without ':'");
}

function cadence(id: string, schedule: QueueSchedule<Record<string, AnyJob>>): RepeatOptions {
  const { every, cron, timezone } = schedule;
  if (every !== undefined) {
    if (!Number.isSafeInteger(every) || every <= 0 || cron !== undefined || timezone !== undefined)
      throw new TypeError(
        `Schedule '${id}' requires positive integer every (ms) without cron or timezone`,
      );
    return { every };
  }
  if (typeof cron !== "string" || !cron.trim())
    throw new TypeError(`Schedule '${id}' requires every or cron`);
  if (timezone !== undefined && (typeof timezone !== "string" || !timezone.trim()))
    throw new TypeError(`Invalid timezone for schedule '${id}'`);
  const repeat = { pattern: cron, tz: timezone ?? "UTC" };
  try {
    if (!getNextMillis(Date.now(), repeat)) throw new Error("No next occurrence");
  } catch (cause) {
    throw new TypeError(`Invalid cron or timezone for schedule '${id}'`, { cause });
  }
  return repeat;
}

/** Validate the whole registry before issuing even the first schedule mutation. */
export async function prepareSchedules(
  definition: QueueDefinition,
  queue: Queue<unknown, unknown>,
  signal: AbortSignal,
) {
  const changes: (() => Promise<unknown>)[] = [];
  const { schedules = {}, retireSchedules = [] } = definition;
  if (!schedules || typeof schedules !== "object" || Array.isArray(schedules))
    throw new TypeError("schedules must be a record keyed by scheduler ID");
  if (!Array.isArray(retireSchedules))
    throw new TypeError("retireSchedules must be an array of scheduler IDs");
  for (const [id, schedule] of Object.entries(schedules)) {
    signal.throwIfAborted();
    checkId(id);
    const { job, input, options } = schedule;
    if (typeof job !== "string" || !Object.hasOwn(definition.jobs, job))
      throw new TypeError(`Unknown job for schedule '${id}' on queue '${definition.name}'`);
    const repeat = cadence(id, schedule);
    const contract = definition.jobs[job];
    const opts = submissionOptions(definition, contract, options);
    for (const key of ["jobId", "delay", "deduplication", "repeat"])
      if (Reflect.get(opts, key) !== undefined)
        throw new TypeError(`Schedule '${id}' cannot set ${key}`);
    const data = serializeInput(input);
    await validateInput(contract, data, job);
    changes.push(async () => {
      // Queue.upsertJobScheduler substitutes {} for null. Use the same native
      // scheduler directly to preserve every validated JSON wire value.
      const scheduler = await queue.jobScheduler;
      signal.throwIfAborted();
      const scheduled = await scheduler.upsertJobScheduler(id, repeat, job, data, opts, {
        override: true,
      });
      if (!scheduled) throw new Error(`Schedule '${id}' has no next occurrence`);
    });
  }
  for (const id of new Set(retireSchedules)) {
    checkId(id);
    if (Object.hasOwn(schedules, id))
      throw new TypeError(`Schedule '${id}' cannot be both declared and retired`);
    changes.push(() => queue.removeJobScheduler(id));
  }
  return changes;
}
