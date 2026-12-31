import type { StandardSchemaV1 } from "@standard-schema/spec";

export type { StandardSchemaV1 };

export type FormPath = readonly (string | number)[];

const messages = {
  invalid: "Check this value.",
  invalid_type: "Enter a value of the expected type.",
  too_small: "The value is too small or too short.",
  too_big: "The value is too large or too long.",
  invalid_format: "Check the format of this value.",
};

export type FormIssueCode = keyof typeof messages;
export interface FormIssue {
  readonly path: FormPath;
  readonly code: FormIssueCode | "request_failed";
  readonly message: string;
}

export type FormResult<T> = { value: T; issues?: undefined } | { issues: readonly FormIssue[] };

function isCode(code: unknown): code is FormIssueCode {
  return typeof code === "string" && Object.hasOwn(messages, code);
}

/** Normalize native issues without joining paths or grouping away repeated errors. */
export function formIssues(issues: readonly StandardSchemaV1.Issue[]): FormIssue[] {
  return issues.map((issue) => {
    const path = issue.path?.map((part) => (typeof part === "object" ? part.key : part)) ?? [];
    const code = "code" in issue && isCode(issue.code) ? issue.code : "invalid";
    return {
      path: path.every(isSegment) ? path : [],
      code,
      message: issue.message || messages[code],
    };
  });
}

/** Accept raw input and return the schema's decoded output. Validator exceptions propagate. */
export async function validateForm<Input, Output>(
  schema: StandardSchemaV1<Input, Output>,
  input: unknown,
  options?: StandardSchemaV1.Options,
): Promise<FormResult<Output>> {
  const result = await schema["~standard"].validate(input, options);
  return result.issues ? { issues: formIssues(result.issues) } : { value: result.value };
}

export interface FormErrorBody {
  code: "INVALID_FORM";
  issues: { path: (string | number)[]; code: FormIssueCode }[];
}

export interface FormError {
  status: 422;
  value: FormErrorBody;
}

function isSegment(part: unknown): part is string | number {
  return (
    typeof part === "string" ||
    (typeof part === "number" && Number.isSafeInteger(part) && part >= 0)
  );
}

/** Use for a decoded HTTP response body. */
export function isFormErrorBody(body: unknown): body is FormErrorBody {
  return (
    !!body &&
    typeof body === "object" &&
    "code" in body &&
    body.code === "INVALID_FORM" &&
    "issues" in body &&
    Array.isArray(body.issues) &&
    body.issues.length > 0 &&
    body.issues.every(
      (issue: unknown) =>
        !!issue &&
        typeof issue === "object" &&
        "code" in issue &&
        isCode(issue.code) &&
        "path" in issue &&
        Array.isArray(issue.path) &&
        issue.path.every(isSegment),
    )
  );
}

/** Narrow an Eden error, including the error thrown by Eden Query. */
export function isFormError(error: unknown): error is FormError {
  return (
    !!error &&
    typeof error === "object" &&
    "status" in error &&
    error.status === 422 &&
    "value" in error &&
    isFormErrorBody(error.value)
  );
}

/** Only display local copy. Unknown failures, including native 422s, get one form message. */
export function parseFormError(
  error: unknown,
  fallback = "Could not submit the form. Please try again.",
): FormIssue[] {
  const body = isFormError(error) ? error.value : isFormErrorBody(error) ? error : undefined;
  if (!body) return [{ path: [], code: "request_failed", message: fallback }];
  return body.issues.map(({ path, code }) => ({ path: [...path], code, message: messages[code] }));
}

export type FormMessage = (issue: FormIssue) => string | undefined;

/** A single string is a literal field name, including any dots or brackets. */
export function getFieldMessages(
  issues: readonly FormIssue[] | undefined,
  field: string | FormPath,
  format?: FormMessage,
): string[] {
  const path = typeof field === "string" ? [field] : field;
  return (issues ?? [])
    .filter(
      (issue) => issue.path.length === path.length && path.every((key, i) => issue.path[i] === key),
    )
    .map((issue) => format?.(issue) ?? issue.message);
}

export function getFormMessages(
  issues: readonly FormIssue[] | undefined,
  format?: FormMessage,
): string[] {
  return getFieldMessages(issues, [], format);
}
