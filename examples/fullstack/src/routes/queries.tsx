import { createFileRoute } from "@prinpo/stack/react";

import { queryClient } from "../client";
import { greetingOptions } from "../features/queries/greeting";
import { Queries } from "../features/queries/view";

export const Route = createFileRoute("/queries")({
  loader: () => queryClient.query(greetingOptions),
  component: Queries,
});
