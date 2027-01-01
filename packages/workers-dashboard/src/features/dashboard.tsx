import { cn } from "cn";
import {
  AlertTriangle,
  Cpu,
  Database,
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

import { type State, standalone } from "../client";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "../ui/sheet";
import { Skeleton } from "../ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { TooltipProvider } from "../ui/tooltip";
import { JobActivity } from "./activity";
import { Hint, count, time } from "./common";
import { Inspector } from "./job-details";
import { QueueList, blocked } from "./queue-list";
import { QueueStates } from "./queue-states";
import { QueueTabs } from "./queue-tabs";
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

export function Dashboard() {
  const { result, query, navigate, live, setLive, busy, error, samples, refresh } = useDashboard();
  const [tab, setTab] = useState("jobs");
  const [term, setTerm] = useState("");
  const [drawer, setDrawer] = useState(false);
  const data = result?.data;
  const displayed = result?.query ?? query;
  const queue = data?.queues[displayed.queue];
  function showTab(tab: string) {
    setTab(tab);
    document.querySelector(".queue-tabs")?.scrollIntoView({ block: "start" });
  }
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
    showTab("jobs");
    navigate({ ...displayed, state, start, holds: undefined, page: 0, id: undefined });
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
                aria-label={stalled.length + " queues with pending jobs and no worker heartbeats"}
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
          <img className="hidden dark:block" src="/prinpo-dark.svg" alt="Prinpo" />{" "}
          {standalone ? "Prinpo" : "Stack"} <span>/</span> <b>Workers</b>
        </div>
        {data?.redisUri && (
          <div className="redis-uri muted">
            {data.remote && (
              <Badge variant="outline" className="warning max-w-[45%]">
                Remote ·{" "}
                <span className="truncate" title={data.profile}>
                  {data.profile}
                </span>
              </Badge>
            )}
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
              <span className="min-w-[7ch]">{status}</span>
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
                      ? "Pending jobs with no worker heartbeats. Check worker processes and the queue prefix."
                      : queue.workerCount === null
                        ? "Worker heartbeats unavailable"
                        : "View worker heartbeats"
                  }
                >
                  <Button
                    className={cn("worker-count", waitingForWorkers && "warning")}
                    aria-label={queue.workerCount === null ? "Workers unknown" : undefined}
                    aria-live="polite"
                    variant="ghost"
                    size="sm"
                    onClick={() => showTab("workers")}
                  >
                    {waitingForWorkers ? <AlertTriangle /> : <Server />}
                    {waitingForWorkers
                      ? "No heartbeats"
                      : queue.workerCount === null
                        ? "Unknown"
                        : count(queue.workerCount) +
                          (queue.telemetry === "mixed" ? " Stack heartbeat" : " worker") +
                          (queue.workerCount === 1 ? "" : "s")}
                  </Button>
                </Hint>
                {queue.definitions && (
                  <Hint label="Queue settings from the local registry. Deployed workers may differ.">
                    <Button variant="ghost" size="sm" onClick={() => showTab("definitions")}>
                      <Cpu />
                      Concurrency {queue.concurrency} · {queue.execution}
                    </Button>
                  </Hint>
                )}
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
              onChange={(id) => navigate({ ...displayed, id })}
              data={data}
              index={displayed.queue}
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
