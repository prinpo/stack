import {
  type FormIssue,
  getFieldMessages,
  getFormMessages,
  parseFormError,
  validateForm,
} from "@prinpo/stack/forms";
import { useMutation } from "@prinpo/stack/query";
import { type FormEvent, useState } from "react";

import { eden } from "../../client";
import { formatMessageInput } from "../../validation/messages";

export function FormatMessageForm() {
  const [issues, setIssues] = useState<readonly FormIssue[]>([]);
  const format = useMutation(
    eden.jobs.format.post.mutationOptions({
      onError(error) {
        setIssues(parseFormError(error));
      },
    }),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    format.reset();
    const input = Object.fromEntries(new FormData(event.currentTarget));
    const result = await validateForm(formatMessageInput, input);
    setIssues(result.issues ?? []);
    if (!result.issues) format.mutate(result.value);
  }

  const errors = getFieldMessages(issues, "text");
  return (
    <form onSubmit={submit}>
      <label htmlFor="format-text">Validate a message and send it to the worker</label>
      <div className="input-row">
        <input
          id="format-text"
          name="text"
          aria-invalid={errors.length > 0}
          aria-describedby="format-errors"
          disabled={format.isPending}
        />
        <button type="submit" disabled={format.isPending}>
          Format message
        </button>
      </div>
      <p role="alert" id="format-errors">
        {[...errors, ...getFormMessages(issues)].join(" ")}
      </p>
      <p role="status">{format.isPending ? "Formatting…" : format.data?.text}</p>
    </form>
  );
}
