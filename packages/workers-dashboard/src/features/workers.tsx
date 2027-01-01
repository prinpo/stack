import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Blank, type Queue, count, duration, time } from "./common";
import { type Sample, historySize, observed } from "./history";

function Heartbeats({ samples, index, id }: { samples: Sample[]; index: number; id: string }) {
  // Start at the first sighting. A worker's clock can differ from the dashboard's.
  const checks = samples.map((s) => observed(s, index, id));
  const observations = checks.slice(checks.indexOf(true));
  const seen = observations.filter(Boolean).length;
  const total = observations.filter((value) => value !== undefined).length;
  return (
    <div className="heartbeat-health">
      <div role="img" aria-label={`Heartbeat seen on ${seen} of ${total} observations`}>
        {Array.from({ length: historySize }, (_, i) => {
          const position = i + observations.length - historySize;
          return <i key={i} data-seen={position < 0 ? "empty" : observations[position]} />;
        })}
      </div>
      <span className="muted" aria-hidden="true">
        {seen}/{total} checks
      </span>
    </div>
  );
}

function lastEvent(label: string, timestamp: number | null, now: number) {
  return (
    <small className="block" title={timestamp ? time(timestamp) : undefined}>
      {label} {timestamp && timestamp <= now ? duration(now - timestamp) + " ago" : "—"}
    </small>
  );
}

export function Workers({
  queue,
  samples,
  index,
  now,
}: {
  queue: Queue;
  samples: Sample[];
  index: number;
  now: number;
}) {
  if (queue.telemetry === "native")
    return (
      <Blank
        title="Worker count unknown"
        hint="Native BullMQ workers do not publish Stack heartbeats. Inspect active jobs and recent outcomes for activity."
      />
    );
  type Worker = NonNullable<Queue["workers"]>[number];
  const recent = new Map<string, { worker: Worker; lastSeen: number }>();
  for (const sample of samples.toReversed()) {
    sample.heartbeats[index]?.workers.forEach((worker, key) => {
      if (!recent.has(key)) recent.set(key, { worker, lastSeen: sample.time });
    });
  }
  const visible = queue.workers?.length ?? 0;
  const { workerCount } = queue;
  const partial = workerCount !== null && visible < workerCount;
  if (!recent.size) {
    if (partial || !queue.workers || workerCount === null)
      return (
        <Blank
          title={partial ? "Worker details unavailable" : "Worker heartbeats unavailable"}
          hint="Check Redis read permissions and the deployed worker version."
        />
      );
    return (
      <Blank
        title="No recent worker heartbeats"
        hint="Check the worker process, queue prefix and heartbeat support in the deployed version."
      />
    );
  }
  // Keep the full current sample plus at most 100 prior workers during fleet turnover.
  // Sort by identity so a renewal does not move a worker to the top of the table.
  const rows = [...recent]
    .slice(0, visible + 100)
    .sort(
      ([keyA, a], [keyB, b]) =>
        a.worker.name.localeCompare(b.worker.name) || keyA.localeCompare(keyB),
    );
  return (
    <>
      {partial && (
        <p className="note">
          Details available for {count(visible)} of {count(workerCount)} workers. Each check
          includes up to 100 of the newest heartbeats.
        </p>
      )}
      <Table className="workers">
        <TableHeader>
          <TableRow>
            <TableHead>Worker</TableHead>
            <TableHead>Host / PID</TableHead>
            <TableHead>Active / concurrency</TableHead>
            <TableHead>Last job events</TableHead>
            <TableHead>Heartbeat history</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(([key, { worker, lastSeen }]) => {
            const { name, identity, active, ageMs, lastCompletedAt, lastFailedAt } = worker;
            const current = observed(samples.at(-1)!, index, key);
            return (
              <TableRow key={key}>
                <TableCell>
                  <strong className="block truncate" title={name || identity.service}>
                    {name || identity.service || "Unnamed worker"}
                  </strong>
                  {identity.service && name && (
                    <small className="block truncate" title={identity.service}>
                      {identity.service}
                    </small>
                  )}
                  <code className="block truncate text-xs muted select-all" title={identity.id}>
                    {identity.id}
                  </code>
                </TableCell>
                <TableCell>
                  <span className="block truncate" title={identity.host + " / " + identity.pid}>
                    {identity.host || "—"} / {identity.pid}
                  </span>
                  <small className="block muted truncate" title={identity.version}>
                    Version {identity.version || "—"}
                  </small>
                </TableCell>
                <TableCell>
                  {current ? (
                    <>
                      <span>
                        {active} / {identity.concurrency}
                      </span>
                      <small className="block muted">
                        Uptime {duration(now - identity.started)}
                      </small>
                      <small className="block muted">Heartbeat {duration(ageMs)} ago</small>
                    </>
                  ) : current === false ? (
                    <span className="warning">Last seen {duration(now - lastSeen)} ago</span>
                  ) : (
                    <span className="muted">{partial ? "Not sampled" : "Check unavailable"}</span>
                  )}
                </TableCell>
                <TableCell>
                  {lastEvent("Completed", lastCompletedAt, now)}
                  {lastEvent("Failed", lastFailedAt, now)}
                </TableCell>
                <TableCell>
                  <Heartbeats samples={samples} index={index} id={key} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {recent.size > rows.length && (
        <p className="note">
          Showing the 100 most recently observed prior workers alongside current heartbeats.
        </p>
      )}
      <p className="note heartbeat-key">
        <span>
          <i data-seen="true" /> Heartbeat seen
        </span>
        <span>
          <i data-seen="false" /> Missing
        </span>
        <span>
          <i /> Unavailable or not sampled
        </span>
        <span>Last {historySize} checks in this tab, newest on the right.</span>
      </p>
    </>
  );
}
