import { useMutation } from "@prinpo/stack/query";
import {
  ChevronRight,
  Clock,
  CopyPlus,
  FilePenLine,
  Pause,
  Play,
  RotateCcw,
  Zap,
} from "lucide-react";
import { useState } from "react";

import { type Snapshot, eden } from "../client";
import { type Operation, available } from "../shared/operations";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

function actionError(status: number) {
  const errors: Record<number, string> = {
    401: "Session expired. Reopen the private link.",
    403: "Action unavailable. Check your session and Redis permissions.",
    409: "Job changed. Refresh and review it before trying again.",
    413: "Input exceeds the size limit of 64 KiB.",
    422: "Input does not match the local job schema. Check the JSON fields and types.",
    429: "Another change is in progress. Try again shortly.",
  };
  return errors[status] ?? "Could not confirm the change. Check Redis and refresh before retrying.";
}

const choices = {
  pause: {
    success: "Job paused. Find it under Delayed.",
    label: "Pause job",
    icon: Pause,
    description:
      "Hold this job in Delayed until you resume it or 1 Jan 2099 UTC. This replaces any current schedule.",
  },
  resume: {
    success: "Job resumed.",
    label: "Resume job",
    icon: Play,
    description: "Return this job to the queue now, keeping its priority.",
  },
  retry: {
    success: "Retry queued.",
    label: "Retry job",
    icon: RotateCcw,
    description:
      "Requeue this ID with its current input and reset both attempt counters. This may repeat side effects.",
  },
  promote: {
    success: "Job queued.",
    label: "Run now",
    icon: Zap,
    description: "Remove the delay and return this job to the queue.",
  },
  reschedule: {
    success: "Delay updated.",
    label: "Reschedule",
    icon: Clock,
    description: "Replace the remaining delay, starting from now.",
  },
  edit: {
    success: "Input saved.",
    label: "Edit input",
    icon: FilePenLine,
    description: "Save validated JSON on this job. The schedule and job ID stay the same.",
  },
  clone: {
    success: "Clone queued.",
    label: "Clone job",
    icon: CopyPlus,
    description:
      "Enqueue a new ID with the local defaults. You can edit its input first. The original stays unchanged.",
  },
};

type SelectedJob = NonNullable<Snapshot["job"]>;
export type Controls = { data: Snapshot; index: number; onChange: (id: string) => void };

export function JobActions({ data, job, index, onChange }: Controls & { job: SelectedJob }) {
  const [draft, setDraft] = useState<{ operation: Operation; original: SelectedJob }>();
  const [input, setInput] = useState("");
  const [minutes, setMinutes] = useState("15");
  const change = useMutation(eden.actions.post.mutationOptions());
  const busy = change.isPending;
  const [invalidJson, setInvalidJson] = useState(false);
  const queue = data.queues[index];
  if (!data.actions)
    return (
      <Alert role="note">
        <AlertTitle>Read-only session</AlertTitle>
        <AlertDescription>
          Restart the dashboard with <code>--actions</code> to manage jobs. Add{" "}
          <code>--payloads</code> to edit or clone inputs.
        </AlertDescription>
      </Alert>
    );
  if (!queue.definitions?.some((d) => d.name === job.name))
    return <p>No local definition for this job. Actions are unavailable.</p>;
  const options = available(job, data.payloads && !!job.payload?.inputVersion);
  if (!draft)
    return (
      <>
        {change.isSuccess && (
          <Alert role="status">{choices[change.variables.operation].success}</Alert>
        )}
        {job.state === "active" && (
          <p className="muted">This job is running. You can’t pause or edit a running handler.</p>
        )}
        {job.state === "unknown" && (
          <p>Refresh to check the current state before making changes.</p>
        )}
        <div className="grid gap-1">
          {options.map((operation) => {
            const { icon: Icon, label } = choices[operation];
            return (
              <Button
                key={operation}
                className="justify-start gap-3"
                variant="ghost"
                onClick={() => {
                  change.reset();
                  setInvalidJson(false);
                  setDraft({ operation, original: job });
                  setInput(JSON.stringify(job.payload?.input, null, 2) ?? "");
                }}
              >
                <Icon />
                {label}
                <ChevronRight className="ml-auto muted" />
              </Button>
            );
          })}
        </div>
        {!data.payloads ? (
          <p className="muted">
            Add <code>--payloads</code> to edit or clone inputs.
          </p>
        ) : (
          !job.payload?.inputVersion && (
            <p className="muted">Editing and cloning require a stored input up to 64 KiB.</p>
          )
        )}
      </>
    );
  const { operation, original } = draft;
  const { label, description } = choices[operation];
  const editing = operation === "edit" || operation === "clone";
  const stale =
    job.name !== original.name ||
    job.created !== original.created ||
    job.state !== original.state ||
    job.held !== original.held ||
    (editing && job.payload?.inputVersion !== original.payload?.inputVersion);
  const error = invalidJson
    ? "Enter valid JSON. Wrap text in double quotes."
    : change.error && actionError(change.error.status);
  function submit() {
    setInvalidJson(false);
    if (editing) {
      try {
        JSON.parse(input);
      } catch {
        setInvalidJson(true);
        return;
      }
    }
    const { id, created, state, held, name } = original;
    if (state === "unknown") return;
    change.mutate(
      {
        queue: index,
        id,
        created,
        state,
        held,
        name,
        operation,
        ...(editing && { input, version: original.payload?.inputVersion ?? undefined }),
        ...(operation === "reschedule" && { minutes: Number(minutes) }),
      },
      {
        onSuccess: (result) => {
          setDraft(undefined);
          onChange(result.id);
        },
      },
    );
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !stale) submit();
      }}
    >
      <h3>{label}</h3>
      <p>{description}</p>
      {editing && (
        <label className="grid gap-2">
          Input JSON
          <Textarea
            className="font-mono min-h-40 max-h-80"
            spellCheck={false}
            value={input}
            disabled={busy}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
      )}
      {operation === "reschedule" && (
        <label className="grid gap-2">
          Delay in minutes
          <Input
            type="number"
            min={1}
            max={525600}
            required
            value={minutes}
            onChange={(event) => setMinutes(event.target.value)}
          />
        </label>
      )}
      {data.remote && (
        <strong className="warning">
          This changes {data.profile} / {queue.name} on remote Redis.
        </strong>
      )}
      {(error || stale) && (
        <Alert variant="destructive">
          {stale ? "This job changed. Cancel and review the latest version." : error}
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" disabled={busy} variant="outline" onClick={() => setDraft(undefined)}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy || stale}>
          {busy ? "Applying…" : operation === "edit" ? "Save input" : label}
        </Button>
      </div>
    </form>
  );
}
