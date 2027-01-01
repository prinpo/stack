import { createFileRoute } from "@prinpo/stack/react";

import { Home } from "../components/home";
import { head } from "../lib/guides";
export const Route = createFileRoute("/")({
  head: () =>
    head(
      "Stack — One Bun app. From route to worker.",
      "Build React routes, typed Elysia APIs and background jobs in one TypeScript project with Stack.",
    ),
  component: Home,
});
