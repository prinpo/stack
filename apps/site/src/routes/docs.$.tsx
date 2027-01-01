import { createFileRoute } from "@prinpo/stack/react";

import { Reader } from "../components/reader";
import { guideHead, loadGuide } from "../lib/guides";
export const Route = createFileRoute("/docs/$")({
  loader: ({ params }) => loadGuide("/docs/" + params._splat),
  head: ({ loaderData }) => guideHead(loaderData?.guide),
  component: Guide,
});
function Guide() {
  return <Reader {...Route.useLoaderData()} />;
}
