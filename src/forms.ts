import type { StandardSchemaV1 } from "@standard-schema/spec";

export type { StandardSchemaV1 };

export type FormPath = readonly (string | number)[];

// Keep recursive schemas finite while accepting deeper declared paths.
type FieldPath<T, Index, Depth extends unknown[] = []> = Depth["length"] extends 5
  ? readonly (string | Index)[]
  : unknown extends T
    ? readonly (string | Index)[]
    : T extends readonly (infer Item)[]
      ? readonly [Index] | readonly [Index, ...FieldPath<Item, Index, [...Depth, unknown]>]
      : T extends object
        ? {
            [K in keyof T & string]:
              | readonly [K]
              | readonly [K, ...FieldPath<T[K], Index, [...Depth, unknown]>];
          }[keyof T & string]
        : never;

export type FormField<T, Index = number> = T extends unknown
  ? (unknown extends T ? string : keyof T & string) | FieldPath<T, Index>
  : never;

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

/** Partial locale catalog. Missing entries retain the current local message. */
export type FormDictionary = Partial<Record<FormIssue["code"], string>>;

export function formMessages(dictionary: FormDictionary): FormMessage {
  return ({ code }) => (Object.hasOwn(dictionary, code) ? dictionary[code] : undefined);
}

/** Map application-owned error codes to concrete input fields or the whole form. */
export type FormIssueMap<Input, Code extends string> = Record<
  Code,
  {
    field: FormField<Input> | readonly [];
    code: FormIssueCode;
  }
>;

/** Ignore server copy and paths, including for unexpected runtime codes. */
export function mapFormIssues<Input, Code extends string>(
  issues: readonly { code: Code }[],
  mapping: FormIssueMap<Input, Code>,
): FormIssue[] {
  return issues.map((issue) => {
    const target = Object.hasOwn(mapping, issue.code) ? mapping[issue.code] : undefined;
    const field: string | FormPath = target?.field ?? [];
    const code = target?.code ?? "invalid";
    return {
      path: typeof field === "string" ? [field] : field,
      code,
      message: messages[code],
    };
  });
}
