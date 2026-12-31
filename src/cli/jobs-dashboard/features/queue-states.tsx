import { ChevronRight, CircleHelp } from "lucide-react";

import type { Snapshot, State } from "../client";
import type { Sample } from "./history";

import { Button } from "../ui/button";
import { Card, CardAction, CardContent, CardFooter, CardHeader, CardTitle } from "../ui/card";
import { Hint, count, duration, exact, labels, stateNames } from "./common";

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
