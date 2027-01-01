const descriptions = {
  configuration: "Check provider configuration and timeoutMs",
  invalid_message: "Invalid email message",
  authentication: "Check provider credentials and permissions",
  rate_limit: "Provider rate limit reached",
  rejected: "Provider rejected the message",
  unavailable: "Provider unavailable",
  invalid_response: "Unexpected provider response",
  timeout: "Send timed out",
  aborted: "Send cancelled",
  transport: "Transport failed",
};

export type EmailErrorCode = keyof typeof descriptions;

/** Deliberately omit credentials, provider bodies, message content and raw causes. */
export class EmailError extends Error {
  constructor(
    readonly provider: string,
    readonly code: EmailErrorCode,
    readonly status?: number,
    readonly field?: string,
  ) {
    super(
      `Email (${provider}): ${descriptions[code]}${field ? ` (${field})` : ""}${status ? ` [${status}]` : ""}`,
    );
    this.name = "EmailError";
  }
}
