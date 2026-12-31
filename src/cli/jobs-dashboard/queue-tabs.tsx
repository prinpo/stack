import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ListFilter,
  Search,
  X,
} from "lucide-react";
import { useRef, useState } from "react";

import type { Sample } from "./activity";
import type { Selection, Snapshot } from "./inspect";
import type { State } from "./queries";

import {
  Blank,
  Hint,
  type Job,
  Progress,
  type Queue,
  Status,
  count,
  duration,
  elapsed,
  intervalLabel,
  labels,
  stateNames,
  time,
} from "./common";
import { CodeBlock } from "./job-details";
import { Button } from "./ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "./ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { historySize } from "./use-dashboard";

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

function Workers({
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

function Definitions({ queue }: { queue: Queue }) {
  return (
    <>
      <p className="note">
        Local registry · {queue.alias} · {queue.execution} · Concurrency {queue.concurrency}.
        Deployed settings may differ.
      </p>
      {!queue.definitions.length && (
        <Blank title="No local definitions" hint="Retained jobs are still available in Jobs." />
      )}
      {queue.definitions.map((d) => (
        <article key={d.name}>
          <strong>{d.name}</strong>
          <p>Validator · {d.vendor}</p>
          <p>Allowed phases · {d.phases.join(", ")}</p>
          <CodeBlock
            label="Configured defaults"
            value={Object.keys(d.defaults).length ? d.defaults : "BullMQ defaults"}
          />
        </article>
      ))}
    </>
  );
}

type SortKey = "Duration" | "Enqueued" | "Job";
function jobTableValue(job: Job, key: SortKey, now: number) {
  if (key === "Job") return job.name;
  return key === "Enqueued" ? job.created : (elapsed(job, now) ?? -1);
}
function Jobs({ jobs, now, open }: { jobs: Job[]; now: number; open: (id: string) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; direction: number }>();
  function heading(key: SortKey) {
    const direction = sort?.key === key ? sort.direction : 0;
    const Icon = direction === 0 ? ArrowUpDown : direction === 1 ? ArrowUp : ArrowDown;
    return (
      <TableHead
        aria-sort={direction === 0 ? "none" : direction === 1 ? "ascending" : "descending"}
      >
        <Button
          variant="ghost"
          size="xs"
          aria-label={"Sort this page by " + key}
          onClick={() =>
            setSort(direction === 1 ? undefined : { key, direction: direction === -1 ? 1 : -1 })
          }
        >
          {key}
          <Icon />
        </Button>
      </TableHead>
    );
  }
  const rows = sort
    ? [...jobs].sort((a, b) => {
        const x = jobTableValue(a, sort.key, now),
          y = jobTableValue(b, sort.key, now);
        return sort.direction * (x < y ? -1 : x > y ? 1 : 0);
      })
    : jobs;
  return (
    <Table className="jobs">
      <TableHeader>
        <TableRow>
          {heading("Job")}
          <TableHead>State</TableHead>
          <TableHead>Progress</TableHead>
          <TableHead>Attempts / limit</TableHead>
          <TableHead>Starts</TableHead>
          {heading("Duration")}
          {heading("Enqueued")}
          <TableHead aria-label="Inspect" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((job) => (
          <TableRow key={job.id} onClick={() => open(job.id)}>
            <TableCell>
              <Button
                variant="ghost"
                className="job-link"
                onClick={(event) => {
                  event.stopPropagation();
                  open(job.id);
                }}
              >
                <strong className="truncate">{job.name}</strong>
                <code className="truncate">{job.id}</code>
              </Button>
            </TableCell>
            <TableCell>
              <Status held={job.held} state={job.state} />
            </TableCell>
            <TableCell data-field="Progress">
              <Progress job={job} />
            </TableCell>
            <TableCell data-field="Attempts / limit">
              {job.attemptsMade} / {job.attempts ?? "—"}
            </TableCell>
            <TableCell data-field="Starts">{job.attemptsStarted}</TableCell>
            <TableCell data-field="Duration">{duration(elapsed(job, now))}</TableCell>
            <TableCell data-field="Enqueued" title={time(job.created)}>
              {job.created ? duration(Math.max(0, now - job.created)) + " ago" : "—"}
            </TableCell>
            <TableCell>
              <ChevronRight className="size-4" />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function QueueTabs({
  samples,
  data,
  query,
  tab,
  onTab,
  navigate,
  filter,
  term,
  setTerm,
}: {
  data: Snapshot;
  query: Selection;
  samples: Sample[];
  tab: string;
  onTab: (value: string) => void;
  navigate: (query: Selection) => void;
  filter: (value?: State) => void;
  term: string;
  setTerm: (value: string) => void;
}) {
  const { state, page } = query;
  const queue = data.queues[query.queue];
  const input = useRef<HTMLInputElement>(null);
  const [exact, setExact] = useState(false);
  function goToPage(page: number) {
    navigate({ ...query, page });
    document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
  }
  const open = (id: string) => navigate({ ...query, id });
  const matches = exact
    ? data.jobs
    : data.jobs.filter((job) =>
        [job.name, job.id].some((value) => value.toLowerCase().includes(term.toLowerCase())),
      );
  const total = query.holds
    ? data.heldCount
    : (data.interval?.total ?? (state ? queue.totals[state] : 0));
  const pages = Math.max(1, Math.min(400, Math.ceil(total / 25)));
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(String(value))} className="queue-tabs">
      <div className="toolbar">
        <TabsList variant="line" aria-label="Queue views">
          <TabsTrigger value="jobs">Jobs</TabsTrigger>
          <TabsTrigger value="workers">
            Workers <span>{queue.workers?.length ?? "?"}</span>
          </TabsTrigger>
          <TabsTrigger value="definitions">
            Definitions <span>{queue.definitions.length}</span>
          </TabsTrigger>
        </TabsList>
        {tab === "jobs" && (
          <div className="filters">
            <InputGroup>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                ref={input}
                autoComplete="off"
                maxLength={512}
                value={term}
                onChange={(event) => setTerm(event.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && term && !e.nativeEvent.isComposing) {
                    if (exact || !matches.length || matches.some((job) => job.id === term))
                      open(term);
                    else if (matches.length === 1) open(matches[0].id);
                  }
                  if (e.key === "Escape") {
                    setTerm("");
                    setExact(false);
                  }
                }}
                placeholder={exact ? "Exact ID in this queue" : "Filter page by name or ID"}
                aria-label={exact ? "Exact job ID" : "Filter this page by name or ID"}
              />
              <InputGroupAddon align="inline-end">
                {term && (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Clear search"
                    onClick={() => setTerm("")}
                  >
                    <X />
                  </InputGroupButton>
                )}
                <Hint label="Look up an exact job ID across all states">
                  <InputGroupButton
                    variant="secondary"
                    onClick={() => {
                      if (term) open(term);
                      else {
                        setExact(!exact);
                        input.current?.focus();
                      }
                    }}
                  >
                    {exact && !term ? "Cancel" : "Open ID"}
                  </InputGroupButton>
                </Hint>
              </InputGroupAddon>
            </InputGroup>
            <Select
              value={state ?? "all"}
              onValueChange={(value) => filter(stateNames.find((s) => s === value))}
            >
              <SelectTrigger aria-label="Job state">
                <ListFilter />
                <SelectValue>{state ? labels[state] : "All states"}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false} className="min-w-60">
                <SelectGroup>
                  <SelectItem value="all">All states</SelectItem>
                  {stateNames.map((key) => (
                    <SelectItem key={key} value={key}>
                      <span data-state={key} className="dot" />
                      {labels[key]}
                      <span className="muted ml-auto">{count(queue.totals[key])}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <TabsContent value="jobs" id="rows">
        <div className="scope">
          {state === "delayed" && (query.holds || data.heldCount > 0) && (
            <Button
              size="xs"
              variant={query.holds ? "secondary" : "outline"}
              aria-pressed={!!query.holds}
              onClick={() => navigate({ ...query, holds: !query.holds, page: 0 })}
            >
              On hold · {count(data.heldCount)} {query.holds && <X />}
            </Button>
          )}
          {data.interval && (
            <Button
              aria-label="Clear time interval"
              size="xs"
              variant="outline"
              onClick={() => filter(state)}
            >
              {intervalLabel(data.interval)}
              <X />
            </Button>
          )}
          {state
            ? labels[state] +
              " · " +
              count(total) +
              " retained · Page " +
              (page + 1) +
              " of " +
              pages
            : "Sample · Up to 8 per state"}
          {term && !exact && " · " + matches.length + " matches on this page"}
        </div>
        {matches.length ? (
          <Jobs jobs={matches} now={data.time} open={open} />
        ) : term ? (
          <Blank
            title="No matches on this page"
            hint="Open an exact job ID across all states, or clear your search."
          >
            <Button variant="outline" onClick={() => open(term)}>
              Open ID
            </Button>
          </Blank>
        ) : (
          <Blank
            title={state ? "No jobs in this view" : "No retained jobs"}
            hint={
              state
                ? "Choose another state or browse all jobs."
                : "Jobs appear here when the queue receives work."
            }
          >
            {state && (
              <Button variant="outline" onClick={() => filter()}>
                All states
              </Button>
            )}
          </Blank>
        )}
        <div className="pager">
          {state ? (
            <>
              <span>
                {count(total)} retained{total > 10000 ? " · First 10,000 available" : ""}
              </span>
              <Button
                size="icon-sm"
                variant="outline"
                disabled={!page}
                aria-label="Previous page"
                onClick={() => goToPage(page - 1)}
              >
                <ChevronLeft />
              </Button>
              Page {page + 1} of {pages}
              <Button
                size="icon-sm"
                variant="outline"
                disabled={page + 1 >= pages}
                aria-label="Next page"
                onClick={() => goToPage(page + 1)}
              >
                <ChevronRight />
              </Button>
            </>
          ) : (
            <span>{matches.length} shown · Select a state to browse more.</span>
          )}
        </div>
      </TabsContent>
      <TabsContent value="workers">
        <Workers queue={queue} samples={samples} index={query.queue} now={data.time} />
      </TabsContent>
      <TabsContent value="definitions">
        <Definitions queue={queue} />
      </TabsContent>
    </Tabs>
  );
}
