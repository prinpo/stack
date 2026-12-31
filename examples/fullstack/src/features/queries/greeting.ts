import { eden } from "../../client";

export const greetingOptions = eden.hello.get.queryOptions(
  { name: "Stack" },
  { staleTime: Infinity },
);
