# Run independent workers with native JSON results

HTTP hosts produce jobs. Workers consume and can enqueue follow-ups. Share a queue registry across both entries. `stack dev` starts `src/server/worker.ts` separately when present. Package the module tree under `dist/server/src` so one image supports independently scaled `stack worker` processes and deferred imports.

Share `defineJobContext` resources per worker host. Process and thread sandboxes validate the queue module's default export and manage separate contexts. Worker checks initialize configuration, Redis and processors without consuming jobs.

Keep native handler values and map JSON transport to `JsonResult`, accounting for dates, nonfinite numbers and void. Give each `run` a fresh ID for correlation. Reserve custom IDs and deduplication for `add`. Poll a single stored record for typed status. Applications own durable results and transactions.
