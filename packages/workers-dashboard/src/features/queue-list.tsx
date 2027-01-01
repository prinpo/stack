import { cn } from "cn";
import { Database, Eye, LockKeyhole, Server } from "lucide-react";
import { useState } from "react";

import type { Snapshot, State } from "../client";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Hint, type Queue, count, duration } from "./common";

export function blocked(q: Queue) {
  return !q.paused && q.workerCount === 0 && (q.totals.wait > 0 || q.totals.prioritized > 0);
}

export function QueueList({
  data,
  selected,
  choose,
}: {
  data: Snapshot;
  selected: number;
  choose: (index: number, state?: State) => void;
}) {
  const [search, setSearch] = useState("");
  return (
    <>
      <div className="sidebar-heading">
        Queues <span>{data.queues.length}</span>
      </div>
      {data.queues.length > 6 && (
        <Input
          placeholder="Find queue"
          aria-label="Find queue"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      )}
      <nav aria-label="Queues">
        {data.queues.map((q, i) => {
          if (!q.name.toLowerCase().includes(search.toLowerCase())) return null;
          const workers = q.workerCount;
          const pending = q.totals.wait + q.totals.prioritized + q.totals.paused;
          const label = q.paused
            ? "Paused"
            : workers === null
              ? "Workers unknown"
              : !workers
                ? blocked(q) || q.totals.active || q.totals.delayed
                  ? "No heartbeats"
                  : "Idle · No heartbeats"
                : workers +
                  (q.telemetry === "mixed" ? " Stack heartbeat" : " worker") +
                  (workers === 1 ? "" : "s");
          const age = q.oldestWaiting ? duration(data.time - q.oldestWaiting) : null;
          return (
            <div key={q.alias} className={cn("queue-entry", selected === i && "selected")}>
              <Button
                variant="ghost"
                className="queue-button"
                aria-current={selected === i ? "page" : undefined}
                onClick={() => choose(i)}
                title={age ? q.name + " · Next waiting job enqueued " + age + " ago" : q.name}
              >
                <span className="truncate">{q.name}</span>
                <small className={cn((q.paused || blocked(q)) && "warning")}>
                  {label}
                  {pending > 0 && " · " + count(pending) + " pending"}
                </small>
              </Button>
              {!!q.totals.failed && (
                <Hint label={"View failures in " + q.name}>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="failures"
                    aria-label={q.name + " · " + q.totals.failed + " failed jobs"}
                    onClick={() => choose(i, "failed")}
                  >
                    {count(q.totals.failed)}
                  </Button>
                </Hint>
              )}
            </div>
          );
        })}
        {!data.queues.some((q) => q.name.toLowerCase().includes(search.toLowerCase())) && (
          <p>No queues found.</p>
        )}
      </nav>
      <div className="session">
        <strong>
          <Server />
          {data.profile}
        </strong>
        <span>
          <Database />
          {data.remote ? "Remote" : "Local"} · {data.transport} · DB {data.database}
        </span>
        <span className={cn((data.actions || data.payloads) && "warning")}>
          {data.payloads ? <Eye /> : <LockKeyhole />}
          {data.actions ? "Actions on" : "Read only"} · Payloads{" "}
          {data.payloads ? "visible" : "hidden"}
        </span>
      </div>
    </>
  );
}
