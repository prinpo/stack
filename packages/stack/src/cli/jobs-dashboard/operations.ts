import type { State } from "./server/queries";

export const operations = [
  "pause",
  "resume",
  "retry",
  "promote",
  "reschedule",
  "edit",
  "clone",
] as const;
export type Operation = (typeof operations)[number];

export function available(
  job: { state: State | "unknown"; held: boolean },
  canWriteInput: boolean,
): Operation[] {
  const result: Operation[] = [];
  if (job.state === "unknown") return result;
  const waiting = job.state === "wait" || job.state === "prioritized";
  const delayed = job.state === "delayed";
  if (job.state === "failed") result.push("retry");
  if (job.held) result.push("resume");
  else {
    if (waiting || delayed) result.push("pause");
    if (delayed) result.push("promote", "reschedule");
  }
  if (canWriteInput) {
    if (waiting || delayed || job.state === "failed" || job.state === "paused") result.push("edit");
    result.push("clone");
  }
  return result;
}
