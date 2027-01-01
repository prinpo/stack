import { ChevronLeft, ChevronRight, ListFilter, Search, X } from "lucide-react";
import { useRef, useState } from "react";

import type { Selection, Snapshot, State } from "../client";
import type { Sample } from "./history";

import { maxPages, pageSize, retained, sampleSize } from "../pagination";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "../ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { CodeBlock } from "./code-block";
import { Blank, Hint, type Queue, count, intervalLabel, labels, stateNames, time } from "./common";
import { JobTable } from "./job-table";
import { Workers } from "./workers";

function Schedules({ schedulers }: Pick<Snapshot, "schedulers">) {
  if (!schedulers)
    return (
      <Blank
        title="Schedules unavailable"
        hint="Check Redis read access to the repeat index and scheduler hashes."
      />
    );
  if (!schedulers.total)
    return (
      <Blank
        title="No schedules"
        hint="Native BullMQ job schedulers appear here after registration."
      />
    );
  return (
    <>
      <p className="note">
        Showing {count(schedulers.items.length)} of {count(schedulers.total)} schedules from Redis.
        Scheduled times use your local clock. A worker must pick up the job to schedule the next
        run.
      </p>
      {schedulers.items.map((schedule) => (
        <article key={schedule.id}>
          <strong>
            {schedule.name ?? "Unknown job"} · {schedule.id}
          </strong>
          <p>
            {schedule.every ? (
              <>Every {count(schedule.every)} ms</>
            ) : (
              (schedule.pattern ?? "Unknown interval")
            )}
            {schedule.timezone && <> · {schedule.timezone}</>}
          </p>
          <p>
            Scheduled for {time(schedule.nextAt)}
            {schedule.iteration && <> · Iteration {count(schedule.iteration)}</>}
            {schedule.limit && <> of {count(schedule.limit)}</>}
          </p>
        </article>
      ))}
    </>
  );
}

function Definitions({ queue }: { queue: Queue }) {
  if (!queue.definitions) return null;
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
  const total = retained(data, query);
  const pages = Math.max(1, Math.min(maxPages, Math.ceil(total / pageSize)));
  return (
    <Tabs value={tab} onValueChange={(value) => onTab(String(value))} className="queue-tabs">
      <div className="toolbar">
        <TabsList variant="line" aria-label="Queue views">
          <TabsTrigger value="jobs">Jobs</TabsTrigger>
          <TabsTrigger value="workers">
            {queue.telemetry === "mixed" ? "Stack heartbeats" : "Workers"}{" "}
            <span>{queue.workerCount ?? "?"}</span>
          </TabsTrigger>
          <TabsTrigger value="schedules">
            Schedules <span>{data.schedulers?.total ?? "?"}</span>
          </TabsTrigger>
          {queue.definitions && (
            <TabsTrigger value="definitions">
              Definitions <span>{queue.definitions.length}</span>
            </TabsTrigger>
          )}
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
          {state === "delayed" &&
            data.heldCount !== null &&
            (query.holds || data.heldCount > 0) && (
              <Button
                size="xs"
                variant={query.holds ? "secondary" : "outline"}
                aria-pressed={!!query.holds}
                onClick={() =>
                  navigate({ ...query, holds: query.holds ? undefined : "1", page: 0 })
                }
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
            : `Sample · Up to ${sampleSize} per state`}
          {term && !exact && " · " + matches.length + " matches on this page"}
        </div>
        {matches.length ? (
          <JobTable jobs={matches} now={data.time} open={open} />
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
                {count(total)} retained
                {total > maxPages * pageSize ? " · First 10,000 available" : ""}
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
        {queue.telemetry === "mixed" && (
          <p className="note">
            Only Stack workers publish heartbeats. Native BullMQ workers can process jobs without
            appearing here.
          </p>
        )}
        <Workers queue={queue} samples={samples} index={query.queue} now={data.time} />
      </TabsContent>
      <TabsContent value="schedules">
        <Schedules schedulers={data.schedulers} />
      </TabsContent>
      <TabsContent value="definitions">
        <Definitions queue={queue} />
      </TabsContent>
    </Tabs>
  );
}
