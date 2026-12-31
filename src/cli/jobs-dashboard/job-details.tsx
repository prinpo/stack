import { Check, Copy, LockKeyhole } from "lucide-react";
import { useState } from "react";

import type { Snapshot } from "./inspect";

import { Blank, Progress, type Queue, Status, duration, elapsed, time } from "./common";
import { type Controls, JobActions } from "./job-actions";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet";
import { Skeleton } from "./ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

function CopyButton({ value, label }: { value: string; label: string }) {
  const [message, setMessage] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("Copied");
    } catch {
      setMessage("Select text to copy");
    }
    setTimeout(() => setMessage(""), 2000);
  }
  return (
    <Button variant="ghost" size="xs" onClick={copy} aria-label={"Copy " + label}>
      {message === "Copied" ? <Check /> : <Copy />}
      <span aria-live="polite">{message}</span>
    </Button>
  );
}

export function CodeBlock({ label, value }: { label: string; value: unknown }) {
  if (value === undefined) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <section className="code-block">
      <h3>
        {label}
        <CopyButton value={text} label={label} />
      </h3>
      <pre>{text}</pre>
    </section>
  );
}

function Details({
  data,
  queue,
  job,
  token,
  onChange,
}: Controls & {
  data: Snapshot;
  queue: Queue;
  job: NonNullable<Snapshot["job"]>;
}) {
  const { payload } = job;
  const [tab, setTab] = useState("overview");
  const definition = queue.definitions.find((item) => item.name === job.name);
  const selector = /^[a-zA-Z0-9._:-]+$/.test(job.id) ? job.id : "<job-id>";
  const profile = /^[a-zA-Z0-9._-]+$/.test(data.profile) ? data.profile : "<profile>";
  const command =
    "bunx --no-install stack logs --env " + profile + " --where 'jobId=" + selector + "' --json";
  const fields = {
    Worker: job.worker || "Unrecorded",
    Enqueued: time(job.created),
    "Latest start": time(job.started),
    Finished: time(job.finished),
    "Latest duration": duration(elapsed(job, data.time)),
    "Attempts made / limit": job.attemptsMade + " / " + (job.attempts ?? "—"),
    "Attempts started": job.attemptsStarted,
    Stalls: job.stalls,
    Delay: job.held ? "On hold · 1 Jan 2099 UTC" : duration(job.delay),
    Priority: job.priority,
  };
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <Status held={job.held} state={job.state} />
        <span className="muted">
          {data.payloads ? "Sensitive payloads visible" : "Payloads hidden"}
        </span>
      </div>
      {payload?.error && (
        <Alert variant="destructive">
          <AlertTitle>{job.state === "failed" ? "Failure" : "Previous attempt error"}</AlertTitle>
          <AlertDescription>{payload.error}</AlertDescription>
        </Alert>
      )}
      <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList variant="line" aria-label="Job inspection">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="events">Events ({job.events.length})</TabsTrigger>
          <TabsTrigger value="payload">Data & logs</TabsTrigger>
          <TabsTrigger value="actions">Actions</TabsTrigger>
        </TabsList>
        <TabsContent keepMounted={data.actions} value="actions">
          <JobActions
            data={data}
            job={job}
            index={data.queues.indexOf(queue)}
            token={token}
            onChange={onChange}
          />
        </TabsContent>
        <TabsContent value="overview">
          {job.state === "failed" && !payload?.error && (
            <Alert role="note">
              <AlertTitle>
                {payload ? "No failure reason retained" : "Failure reason hidden"}
              </AlertTitle>
              <AlertDescription>
                <Button variant="link" size="xs" onClick={() => setTab("payload")}>
                  View log options
                </Button>
              </AlertDescription>
            </Alert>
          )}
          <h3>Last progress</h3>
          <Progress job={job} />
          <p className="muted">
            {definition
              ? "Allowed phases · " + definition.phases.join(", ")
              : "No local job definition"}
          </p>
          <dl>
            {Object.entries(fields).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </TabsContent>
        <TabsContent value="events">
          <p className="muted">
            Newest first · From the last 100 queue events. Older steps may be missing.
          </p>
          <ol>
            {job.events.map(({ time: at, event, progress }, i) => (
              <li key={at + "-" + i}>
                <time>{time(at)}</time>
                <strong>{event}</strong>
                {progress && (
                  <span>
                    {progress.phase} · {progress.percent}%
                  </span>
                )}
              </li>
            ))}
          </ol>
          {!job.events.length && <p>No matching events retained.</p>}
        </TabsContent>
        <TabsContent value="payload">
          {payload ? (
            <>
              <CodeBlock label="Deferred failure" value={payload.deferredFailure ?? undefined} />
              <CodeBlock label="Stack traces" value={payload.traces} />
              <CodeBlock
                label={`BullMQ logs · last ${payload.logs.length} of ${payload.logCount}`}
                value={payload.logs.join("\n") || "No log lines retained"}
              />
              <CodeBlock label="Stored input" value={payload.input} />
              <CodeBlock
                label="Output"
                value={payload.output === undefined ? "No result retained" : payload.output}
              />
              <CodeBlock label="Stored options" value={payload.options} />
              <CodeBlock label="Parent" value={payload.parent ?? undefined} />
              <CodeBlock label="Deduplication ID" value={payload.deduplication ?? undefined} />
              <CodeBlock label="Repeat key" value={payload.repeat ?? undefined} />
            </>
          ) : (
            <Alert role="note">
              <LockKeyhole />
              <AlertTitle>Payloads hidden</AlertTitle>
              <AlertDescription>
                Restart with <code>--payloads</code> to inspect inputs, outputs, errors, options and
                BullMQ logs. These can contain secrets.
              </AlertDescription>
            </Alert>
          )}
          <CodeBlock label="Stack handler logs" value={command} />
          <p className="muted">
            Run locally for persisted evlog events. For remote workers, search their logs by queue
            and job ID.
          </p>
        </TabsContent>
      </Tabs>
    </>
  );
}

export function Inspector({
  id,
  data,
  queue,
  loading,
  error,
  close,
  token,
  onChange,
}: Controls & {
  id?: string;
  data: Snapshot;
  queue: Queue;
  loading: boolean;
  error?: string;
  close: () => void;
}) {
  const job = data.job?.id === id ? data.job : null;
  return (
    <Sheet
      open={!!id}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="inspector">
        <SheetHeader>
          <SheetDescription>
            {data.profile} / {queue.name}
          </SheetDescription>
          <SheetTitle>{job?.name ?? "Job details"}</SheetTitle>
          <div className="flex items-center gap-1">
            <code>{id}</code>
            {id && <CopyButton value={id} label="job ID" />}
          </div>
        </SheetHeader>
        {error && <Alert variant="destructive">{error}</Alert>}
        {job ? (
          <Details
            key={job.id}
            token={token}
            onChange={onChange}
            data={data}
            queue={queue}
            job={job}
          />
        ) : loading ? (
          <Skeleton className="h-40" />
        ) : (
          !error && (
            <Blank
              title="Job unavailable"
              hint="Check the ID and queue. Redis may have removed the job."
            />
          )
        )}
      </SheetContent>
    </Sheet>
  );
}
