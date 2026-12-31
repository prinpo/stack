import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Blank, type Queue, duration } from "./common";
import { type Sample, historySize } from "./history";

function Connections({
  samples,
  index,
  id,
  since,
}: {
  samples: Sample[];
  index: number;
  id: string;
  since: number;
}) {
  const observations = samples
    .filter((s) => s.time >= since - 1000)
    .map((s) => s.connections[index]?.has(id));
  const seen = observations.filter(Boolean).length;
  const total = observations.filter((value) => value !== undefined).length;
  return (
    <div className="connection-health">
      <div role="img" aria-label={`Connected on ${seen} of ${total} observations`}>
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
  type Worker = NonNullable<Queue["workers"]>[number];
  const recent = new Map<string, { worker: Worker; lastSeen: number }>();
  for (const sample of samples.toReversed()) {
    sample.connections[index]?.forEach((worker, key) => {
      if (!recent.has(key)) recent.set(key, { worker, lastSeen: sample.time });
    });
  }
  if (!queue.workers && !recent.size)
    return (
      <Blank
        title="Worker discovery unavailable"
        hint="Redis must allow INFO clients and CLIENT LIST, with at most 1,000 connected clients."
      />
    );
  if (!recent.size)
    return (
      <Blank
        title="No worker connections detected"
        hint="Check the worker process and queue prefix."
      />
    );
  // Redis can return clients in any order. Keep a worker in its row even
  // when its latest check is missing or it reconnects with a new client ID.
  const rows = [...recent].sort(
    ([keyA, a], [keyB, b]) =>
      a.worker.name.localeCompare(b.worker.name) || keyA.localeCompare(keyB),
  );
  return (
    <>
      <Table className="workers">
        <TableHeader>
          <TableRow>
            <TableHead>Worker</TableHead>
            <TableHead>Host / PID</TableHead>
            <TableHead>Uptime</TableHead>
            <TableHead>Redis client</TableHead>
            <TableHead>Connection</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(
            ([
              key,
              {
                worker: { id, name, age, idle, identity },
                lastSeen,
              },
            ]) => (
              <TableRow key={key}>
                <TableCell>
                  <strong className="block truncate" title={name || identity?.service}>
                    {name || identity?.service || "Unnamed worker"}
                  </strong>
                  {identity && (
                    <code className="block text-xs muted select-all">{identity.id}</code>
                  )}
                </TableCell>
                <TableCell>
                  {identity ? (
                    <>
                      {identity.service && name && (
                        <strong className="block truncate" title={identity.service}>
                          {identity.service}
                        </strong>
                      )}
                      <span className="block truncate" title={identity.host + " / " + identity.pid}>
                        {identity.host} / {identity.pid}
                      </span>
                      <small className="block muted">Concurrency {identity.concurrency}</small>
                    </>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  {!queue.workers ? (
                    <span className="muted">Check unavailable</span>
                  ) : lastSeen !== now ? (
                    <span className="warning">Last seen {duration(now - lastSeen)} ago</span>
                  ) : identity ? (
                    duration(now - identity.started)
                  ) : (
                    "—"
                  )}
                  <small className="block muted">{duration(age * 1000)} connected</small>
                </TableCell>
                <TableCell>
                  #{id}
                  <small className="block muted">{duration(idle * 1000)} idle</small>
                </TableCell>
                <TableCell>
                  <Connections
                    samples={samples}
                    index={index}
                    id={identity?.id ?? id}
                    since={Math.min(lastSeen, identity?.started ?? lastSeen - age * 1000)}
                  />
                </TableCell>
              </TableRow>
            ),
          )}
        </TableBody>
      </Table>
      <p className="note connection-key">
        <span>
          <i data-seen="true" /> Connected
        </span>
        <span>
          <i data-seen="false" /> Missing
        </span>
        <span>
          <i /> Unavailable
        </span>
        <span>Last {historySize} Redis checks in this tab, newest on the right.</span>
      </p>
    </>
  );
}
