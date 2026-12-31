import { Inbox } from "lucide-react";

import type { Snapshot, State } from "../client";

import { Badge } from "../ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export type Job = Snapshot["jobs"][number];
export type Queue = Snapshot["queues"][number];
export const labels = {
  active: "Active",
  wait: "Waiting",
  delayed: "Delayed",
  completed: "Completed",
  failed: "Failed",
  paused: "Paused",
  prioritized: "Prioritized",
  "waiting-children": "Waiting for children",
} satisfies Record<State, string>;
export const stateNames = Object.keys(labels) as State[];
export const count = (n: number) => n.toLocaleString();
export const time = (ms: number) => (ms ? new Date(ms).toLocaleString() : "—");

export const exact = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });
export function intervalLabel({ start, end }: { start: number; end: number }) {
  const day = (at: number) =>
    new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    day(start) +
    " · " +
    exact(start) +
    " – " +
    (day(end) === day(start) ? "" : day(end) + " · ") +
    exact(end)
  );
}

export function duration(ms: number | null) {
  if (ms === null || ms < 0 || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  if (ms < 3600000) return Math.floor(ms / 60000) + "m " + Math.floor((ms / 1000) % 60) + "s";
  if (ms < 86400000) return Math.floor(ms / 3600000) + "h " + Math.floor((ms / 60000) % 60) + "m";
  return Math.floor(ms / 86400000) + "d " + Math.floor((ms / 3600000) % 24) + "h";
}

export function elapsed(job: Job, now: number) {
  return job.started && (job.finished || job.state === "active")
    ? (job.finished || now) - job.started
    : null;
}

export function Hint({
  label,
  children,
}: {
  label: React.ReactNode;
  children: React.ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function Status({ state, held }: { state: Job["state"]; held: boolean }) {
  return (
    <Badge variant="outline" className="status" data-state={held ? "paused" : state}>
      <span className="dot" />
      {held ? "On hold" : state === "unknown" ? "Unknown" : labels[state]}
    </Badge>
  );
}

export function Progress({ job }: { job: Job }) {
  const step = job.progress;
  if (!step || (!step.percent && step.phase === "processing"))
    return <span className="muted">{step ? "No update" : "Unavailable"}</span>;
  return (
    <div className="progress" data-state={job.state}>
      <div className="flex justify-between gap-2">
        <span className="truncate" title={step.phase}>
          {step.phase}
        </span>
        {step.percent}%
      </div>
      <progress max={100} value={step.percent} aria-label={step.phase} />
    </div>
  );
}

export function Blank({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children?: React.ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Inbox />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{hint}</EmptyDescription>
      </EmptyHeader>
      {children}
    </Empty>
  );
}
