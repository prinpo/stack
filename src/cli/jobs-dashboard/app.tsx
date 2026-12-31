import { cn } from "cn";
import {
  AlertTriangle,
  Cpu,
  Database,
  Eye,
  LockKeyhole,
  Monitor,
  Moon,
  PanelLeft,
  Pause,
  Play,
  RefreshCw,
  Server,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";

import type { Snapshot } from "./inspect";
import type { State } from "./queries";

import { JobActivity, QueueStates } from "./activity";
import { Hint, type Queue, count, duration, time } from "./common";
import { Inspector } from "./job-details";
import { QueueTabs } from "./queue-tabs";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "./ui/sheet";
import { Skeleton } from "./ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { TooltipProvider } from "./ui/tooltip";
import { useDashboard } from "./use-dashboard";

function Theme() {
  const [theme, setTheme] = useState(() => localStorage.getItem("stack-theme") || "system");
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.documentElement.classList.toggle("dark", dark);
      const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (icon) icon.href = dark ? "/prinpo-dark.svg" : "/prinpo-light.svg";
    };
    apply();
    localStorage.setItem("stack-theme", theme);
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  return (
    <ToggleGroup
      size="sm"
      className="segmented"
      aria-label="Color theme"
      value={[theme]}
      onValueChange={([next]) => {
        if (next) setTheme(next);
      }}
    >
      {Object.entries({ system: Monitor, light: Sun, dark: Moon }).map(([value, Icon]) => (
        <Hint key={value} label={value + " theme"}>
          <ToggleGroupItem value={value} aria-label={value + " theme"}>
            <Icon />
          </ToggleGroupItem>
        </Hint>
      ))}
    </ToggleGroup>
  );
}

function blocked(q: Queue) {
  return !q.paused && q.workers?.length === 0 && (q.totals.wait > 0 || q.totals.prioritized > 0);
}

function QueueList({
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
          const workers = q.workers?.length;
          const pending = q.totals.wait + q.totals.prioritized + q.totals.paused;
          const label = q.paused
            ? "Paused"
            : workers === undefined
              ? "Workers unknown"
              : !workers
                ? blocked(q) || q.totals.active || q.totals.delayed
                  ? "No workers"
                  : "Idle · No workers"
                : workers + " worker" + (workers === 1 ? "" : "s");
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

export function Dashboard({ token }: { token: string }) {
  const { result, query, navigate, live, setLive, busy, error, samples, refresh } =
    useDashboard(token);
  const [tab, setTab] = useState("jobs");
  const [term, setTerm] = useState("");
  const [drawer, setDrawer] = useState(false);
  const data = result?.data;
  const displayed = result?.query ?? query;
  const queue = data?.queues[displayed.queue];
  function choose(index: number, state?: State) {
    setDrawer(false);
    setTerm("");
    setTab("jobs");
    navigate({ queue: index, state, page: 0, range: query.range });
    if (state) document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
  }
  function filter(state?: State, start?: number) {
    setTerm("");
    setTab("jobs");
    navigate({ ...displayed, state, start, holds: false, page: 0, id: undefined });
    document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
  }
  const stalled = data?.queues.filter(blocked) ?? [];
  const waitingForWorkers = queue && blocked(queue);
  const sidebar = data && <QueueList data={data} selected={displayed.queue} choose={choose} />;
  const status = error ? "Offline" : !data ? "Connecting" : live ? "Live" : "Paused";
  return (
    <TooltipProvider delay={300}>
      <header>
        <Sheet open={drawer} onOpenChange={setDrawer}>
          <SheetTrigger
            render={
              <Button
                className="mobile-menu"
                variant="ghost"
                size="icon"
                aria-label="Browse queues"
              />
            }
          >
            <PanelLeft />
            {stalled.length > 0 && (
              <span
                className="attention-dot"
                aria-label={stalled.length + " queues with pending jobs and no workers"}
              />
            )}
          </SheetTrigger>
          <SheetContent side="left" className="mobile-sidebar">
            <SheetTitle className="sr-only">Queues</SheetTitle>
            {sidebar}
          </SheetContent>
        </Sheet>
        <div className="brand">
          <img className="dark:hidden" src="/prinpo-light.svg" alt="Prinpo" />
          <img className="hidden dark:block" src="/prinpo-dark.svg" alt="Prinpo" /> Stack{" "}
          <span>/</span> <b>Workers</b>
        </div>
        {data?.remote && (
          <Badge variant="outline" className="warning">
            Remote · {data.profile}
          </Badge>
        )}
        {data?.payloads && <Badge variant="destructive">Payloads visible</Badge>}
        {data?.redisUri && (
          <div className="redis-uri muted">
            <Database aria-hidden="true" />
            <code title={data.redisUri}>{data.redisUri}</code>
          </div>
        )}
        <div className="controls">
          <Hint label={data ? "Snapshot · " + time(data.time) : "Connecting to Redis"}>
            <Button
              size="sm"
              variant="ghost"
              aria-label={live ? "Pause automatic updates" : "Resume automatic updates"}
              disabled={!data && !error}
              onClick={() => setLive(!live)}
            >
              <span className="dot" data-status={status} />
              {status === "Paused" ? (
                <>
                  <span className="hidden sm:inline">Updates paused</span>
                  <span className="sm:hidden">Paused</span>
                </>
              ) : (
                status
              )}
              {data && <time>{new Date(data.time).toLocaleTimeString([], { hour12: false })}</time>}
              {live ? <Pause /> : <Play />}
            </Button>
          </Hint>
          <Hint label="Refresh now">
            <Button variant="ghost" size="icon" aria-label="Refresh now" onClick={refresh}>
              <RefreshCw className={cn(busy && "animate-spin")} />
            </Button>
          </Hint>
          <Theme />
        </div>
      </header>
      <aside>{sidebar}</aside>
      <main>
        {error && (
          <Alert variant="destructive">
            <AlertTriangle />
            <AlertTitle>
              {data ? "Update failed · Showing the last snapshot" : "Unable to connect"}
            </AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {data && queue ? (
          <>
            <div className="heading">
              <h1>{queue.name}</h1>
              {queue.paused && (
                <Badge variant="outline" className="warning">
                  Queue paused
                </Badge>
              )}
              <div className="metadata">
                <Hint
                  label={
                    waitingForWorkers
                      ? "Pending jobs have no workers. Check the worker process and queue prefix."
                      : queue.workers === null
                        ? "Worker discovery unavailable"
                        : "View worker connections"
                  }
                >
                  <Button
                    className={cn("worker-count", waitingForWorkers && "warning")}
                    aria-label={queue.workers === null ? "Workers unknown" : undefined}
                    aria-live="polite"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setTab("workers");
                      document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
                    }}
                  >
                    {waitingForWorkers ? <AlertTriangle /> : <Server />}
                    {waitingForWorkers
                      ? "No workers"
                      : queue.workers === null
                        ? "Unknown"
                        : count(queue.workers.length) +
                          " worker" +
                          (queue.workers.length === 1 ? "" : "s")}
                  </Button>
                </Hint>
                <Hint label="Queue settings from the local registry. Deployed workers may differ.">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setTab("definitions");
                      document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <Cpu />
                    Concurrency {queue.concurrency} · {queue.execution}
                  </Button>
                </Hint>
              </div>
            </div>
            <div className="overview">
              <JobActivity
                key={displayed.queue + "-" + data.activity.range}
                activity={data.activity}
                inspect={filter}
                onRange={(range) => navigate({ ...query, range, start: undefined, page: 0 })}
              />
              <QueueStates
                data={data}
                index={displayed.queue}
                state={displayed.start ? undefined : displayed.state}
                samples={samples}
                filter={filter}
              />
            </div>
            <QueueTabs
              samples={samples}
              key={displayed.queue}
              data={data}
              query={displayed}
              term={term}
              setTerm={setTerm}
              tab={tab}
              onTab={setTab}
              navigate={navigate}
              filter={filter}
            />
            <Inspector
              token={token}
              onChange={(id) => navigate({ ...displayed, id })}
              data={data}
              queue={queue}
              id={query.id}
              loading={query !== displayed && !error}
              error={error}
              close={() => navigate({ ...displayed, id: undefined })}
            />
          </>
        ) : (
          !error && (
            <div role="status" aria-label="Loading queue">
              <Skeleton className="mb-6 h-9 w-48" />
              <Skeleton className="h-80" />
            </div>
          )
        )}
      </main>
    </TooltipProvider>
  );
}
