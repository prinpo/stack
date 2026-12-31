import { Activity, ChevronLeft, ChevronRight, CircleHelp, ScanSearch, X } from "lucide-react";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis, usePlotArea } from "recharts";

import type { Snapshot } from "./inspect";
import type { State } from "./queries";

import {
  Blank,
  Hint,
  type Queue,
  count,
  duration,
  exact,
  intervalLabel,
  labels,
  stateNames,
} from "./common";
import { Button } from "./ui/button";
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "./ui/card";
import { ChartContainer, ChartTooltip } from "./ui/chart";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

type History = Snapshot["activity"];
type Outcome = "completed" | "failed";
const interval = { "15m": "30 s", "1h": "2 min", "24h": "48 min" };
const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit" });

// Taps may arrive before the first tooltip event. Hit-test against the plot
// bounds directly, independent of hover state or the screen's pixel ratio.
function IntervalTargets({ size, select }: { size: number; select: (index: number) => void }) {
  const area = usePlotArea();
  if (!area) return null;
  return (
    <rect
      {...area}
      fill="transparent"
      onClick={(event) => {
        const { left, width } = event.currentTarget.getBoundingClientRect();
        const index = Math.round(((event.clientX - left) * (size - 1)) / width);
        if (index >= 0 && index < size) select(index);
      }}
    />
  );
}

function Plot({
  buckets,
  series,
  select,
  index,
}: {
  buckets: History["buckets"];
  series: Outcome[];
  select: (index: number) => void;
  index?: number;
}) {
  return (
    <ChartContainer className="h-40">
      <AreaChart
        data={buckets}
        margin={{ top: 10, right: 18, left: 0, bottom: 0 }}
        accessibilityLayer
        aria-label="Retained job outcomes. Use left and right arrows for individual intervals."
      >
        <defs>
          {series.map((key) => (
            <linearGradient key={key} id={key} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={`var(--plot-${key})`} stopOpacity={0.24} />
              <stop offset="100%" stopColor={`var(--plot-${key})`} stopOpacity={0.015} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
        <XAxis
          dataKey="start"
          tickFormatter={buckets[0].end - buckets[0].start < 60000 ? exact : clock}
          tickLine={false}
          axisLine={false}
          tickMargin={10}
          minTickGap={30}
          tick={{ fill: "var(--chart-tick)" }}
          fontSize={11}
        />
        <YAxis
          allowDecimals={false}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          width="auto"
          tick={{ fill: "var(--chart-tick)" }}
          fontSize={11}
        />
        {index !== undefined && (
          <ReferenceLine
            x={buckets[index].start}
            stroke="var(--chart-tick)"
            strokeDasharray="3 3"
          />
        )}
        <ChartTooltip
          isAnimationActive={false}
          cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
          content={({ active, label }) => {
            const item = buckets.find((b) => b.start === label);
            if (!active || !item) return null;
            return (
              <div className="plot-tooltip" role="status">
                <p>{intervalLabel(item)}</p>
                {series.map((key) => (
                  <div key={key}>
                    <span>{labels[key]}</span>
                    <b>{count(item[key])}</b>
                  </div>
                ))}
                <p className="mt-1">Select to inspect jobs</p>
              </div>
            );
          }}
        />
        {series.map((key) => (
          <Area
            key={key}
            type="monotone"
            dataKey={key}
            name={labels[key]}
            isAnimationActive={false}
            stroke={`var(--plot-${key})`}
            strokeWidth={2}
            fill={`url(#${key})`}
            fillOpacity={1}
            dot={
              key === "failed"
                ? ({ cx, cy, index }) => (
                    <circle
                      key={index}
                      cx={cx}
                      cy={cy}
                      r={buckets[index]?.failed > 0 ? 3 : 0}
                      fill="var(--plot-failed)"
                    />
                  )
                : false
            }
            activeDot={{ r: 4, stroke: "var(--card)" }}
          />
        ))}
        <IntervalTargets size={buckets.length} select={select} />
      </AreaChart>
    </ChartContainer>
  );
}

export function JobActivity({
  activity,
  onRange,
  inspect,
}: {
  activity: History;
  inspect: (state: Outcome, start: number) => void;
  onRange: (range: History["range"]) => void;
}) {
  // Keep the selected time bounds stable as the live window advances.
  const [pinned, setPinned] = useState<{ history: History; index: number }>();
  const { range, buckets, duration: latency } = pinned?.history ?? activity;
  const selected = pinned && buckets[pinned.index];
  function pin(index: number) {
    setPinned({ history: pinned?.history ?? activity, index });
  }
  const [solo, setSolo] = useState<Outcome>();
  const series: Outcome[] = solo ? [solo] : ["completed", "failed"];
  const completed = buckets.reduce((n, b) => n + b.completed, 0);
  const failed = buckets.reduce((n, b) => n + b.failed, 0);
  const total = completed + failed;
  const rate = total ? (100 * completed) / total : null;
  const success =
    rate === null
      ? "—"
      : rate > 99.9 && failed
        ? ">99.9%"
        : rate < 0.1 && completed
          ? "<0.1%"
          : rate.toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
  return (
    <Card className="activity">
      <CardHeader>
        <CardTitle>
          <Activity />
          {pinned ? "Pinned activity" : "Job activity"}
        </CardTitle>
        <CardAction>
          <ToggleGroup
            className="segmented"
            size="sm"
            aria-label="Activity period"
            value={[range]}
            onValueChange={([next]) => {
              if (next === "15m" || next === "1h" || next === "24h") onRange(next);
            }}
          >
            {Object.keys(interval).map((key) => (
              <ToggleGroupItem value={key} key={key}>
                {key}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between gap-2">
        <div className="legend">
          {(["completed", "failed"] as const).map((key) => (
            <Hint
              key={key}
              label={solo === key ? "Show both series" : "Isolate " + labels[key].toLowerCase()}
            >
              <Button
                size="xs"
                variant="ghost"
                aria-pressed={solo === key}
                data-hidden={!series.includes(key)}
                onClick={() => setSolo(solo === key ? undefined : key)}
              >
                <span className="dot" data-series={key} />
                {labels[key]}{" "}
                <b>{buckets.length ? count(key === "completed" ? completed : failed) : "—"}</b>
              </Button>
            </Hint>
          ))}
          <span className="muted">Retained / {interval[range]}</span>
          {total > 0 && (
            <Hint label="Inspect jobs by interval">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Inspect jobs by interval"
                onClick={() => pin(buckets.length - 1)}
              >
                <ScanSearch />
              </Button>
            </Hint>
          )}
        </div>
        {!buckets.length ? (
          <Blank
            title="Activity unavailable"
            hint="Allow ZCOUNT on the queue’s completed and failed indexes."
          />
        ) : !total ? (
          <Blank
            title="No retained outcomes"
            hint="Try a longer period. Jobs removed by retention are excluded."
          />
        ) : (
          <Plot buckets={buckets} series={series} index={pinned?.index} select={pin} />
        )}
        {pinned && selected && (
          <div className="interval-controls">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Previous interval"
              disabled={!pinned.index}
              onClick={() => pin(pinned.index - 1)}
            >
              <ChevronLeft />
            </Button>
            <time>{intervalLabel(selected)}</time>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Next interval"
              disabled={pinned.index === buckets.length - 1}
              onClick={() => pin(pinned.index + 1)}
            >
              <ChevronRight />
            </Button>
            {(["completed", "failed"] as const).map((key) => (
              <Button
                key={key}
                size="xs"
                variant="outline"
                data-state={key}
                disabled={!selected[key]}
                onClick={() => {
                  inspect(key, selected.start);
                  setPinned(undefined);
                }}
              >
                {count(selected[key])} {labels[key].toLowerCase()}
                <ChevronRight />
              </Button>
            ))}
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Unpin interval"
              onClick={() => setPinned(undefined)}
            >
              <X />
            </Button>
          </div>
        )}
      </CardContent>
      <CardFooter>
        <div>
          <span>Success rate</span>
          <strong>{success}</strong>
        </div>
        <div>
          <span>
            Median runtime <small>· n={latency.sampleSize}</small>
          </span>
          <strong>{duration(latency.median)}</strong>
        </div>
        <div>
          <span>
            P95 runtime <small>· n={latency.sampleSize}</small>
          </span>
          <strong>{duration(latency.p95)}</strong>
        </div>
        <Hint
          label={`Success uses retained outcomes in this period. Runtimes use ${latency.sampleSize} valid last attempts from the latest 50 finishes. Retention can change these values.`}
        >
          <Button variant="ghost" size="icon-xs" aria-label="How metrics are calculated">
            <CircleHelp />
          </Button>
        </Hint>
      </CardFooter>
    </Card>
  );
}

export type Sample = Pick<Snapshot, "time"> & {
  totals: Queue["totals"][];
  connections: (Map<string, NonNullable<Queue["workers"]>[number]> | null)[];
};

function Trend({ samples, index, state }: { samples: Sample[]; index: number; state: State }) {
  const values = samples.map((s) => s.totals[index][state]);
  const low = Math.min(...values),
    high = Math.max(...values);
  if (values.length < 2) return null;
  const points = values
    .map(
      (v, i) =>
        `${(i * 72) / (values.length - 1)},${low === high ? 10 : 18 - (16 * (v - low)) / (high - low)}`,
    )
    .join(" ");
  return (
    <svg viewBox="0 0 72 20" className="trend" aria-hidden="true">
      <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={points} />
    </svg>
  );
}

export function QueueStates({
  data,
  index,
  samples,
  state,
  filter,
}: {
  data: Snapshot;
  index: number;
  samples: Sample[];
  state?: State;
  filter: (value?: State) => void;
}) {
  const queue = data.queues[index];
  const total = Object.values(queue.totals).reduce((a, b) => a + b, 0);
  return (
    <Card className="states">
      <CardHeader>
        <CardTitle>Queue states</CardTitle>
        <CardAction>
          <Hint label="All retained jobs, independent of the chart period. Lines show the last 30 observations in this tab, scaled separately.">
            <Button size="icon-xs" variant="ghost" aria-label="About queue counts">
              <CircleHelp />
            </Button>
          </Hint>
        </CardAction>
      </CardHeader>
      <CardContent>
        {stateNames
          .filter((key, i) => i < 5 || queue.totals[key] || key === state)
          .map((key) => {
            const first = samples[0];
            const description =
              key === "wait" && queue.oldestWaiting
                ? "Time since the next ordinary waiting job was enqueued. This may not be the oldest job."
                : first
                  ? `${labels[key]} · ${first.totals[index][key]} at ${exact(first.time)} → ${queue.totals[key]} at ${exact(data.time)}`
                  : labels[key];
            return (
              <Hint key={key} label={description}>
                <Button
                  variant="ghost"
                  data-state={key}
                  aria-pressed={key === state}
                  onClick={() => filter(state === key ? undefined : key)}
                >
                  <span className="dot" />
                  {labels[key]}
                  {key === "wait" && queue.oldestWaiting ? (
                    <span className="muted">
                      Next job age {duration(data.time - queue.oldestWaiting)}
                    </span>
                  ) : null}
                  {key === "delayed" && !!data.heldCount && (
                    <span className="muted">{count(data.heldCount)} on hold</span>
                  )}
                  <Trend samples={samples} index={index} state={key} />
                  <strong>{count(queue.totals[key])}</strong>
                  <ChevronRight />
                </Button>
              </Hint>
            );
          })}
      </CardContent>
      <CardFooter>
        <Button variant="ghost" onClick={() => filter()}>
          Retained total<strong>{count(total)}</strong>
          <ChevronRight />
        </Button>
      </CardFooter>
    </Card>
  );
}
