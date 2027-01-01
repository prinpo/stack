import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { type Job, Progress, Status, duration, elapsed, time } from "./common";

type SortKey = "Duration" | "Enqueued" | "Job";
function jobTableValue(job: Job, key: SortKey, now: number) {
  if (key === "Job") return job.name;
  return key === "Enqueued" ? job.created : (elapsed(job, now) ?? -1);
}
export function JobTable({
  jobs,
  now,
  open,
}: {
  jobs: Job[];
  now: number;
  open: (id: string) => void;
}) {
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
