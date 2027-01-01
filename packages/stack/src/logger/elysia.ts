import {
  Elysia,
  ElysiaCustomStatusResponse,
  InvalidFileType,
  status as elysiaStatus,
} from "elysia";
import {
  type DrainContext,
  type ErrorOptions,
  type EvlogConfig,
  EvlogError,
  createError,
  defineEvlog,
  initLogger,
  toLoggerConfig,
  toMiddlewareOptions,
} from "evlog";
import { type FsConfig } from "evlog/fs";
import {
  type BaseEvlogOptions,
  type MiddlewareLoggerOptions,
  createMiddlewareLogger,
  extractSafeHeaders,
  getServiceForPath,
  shouldLog,
} from "evlog/toolkit";
import { format } from "node:util";

import { apiError, apiErrorResponse, publicError } from "./errors";
import { developmentDrain } from "./persistence";
import { type RequestFailure, validationDiagnostic } from "./validation";

type FrameworkError = "NOT_FOUND" | "PARSE" | "UNKNOWN";
type FrameworkFields = Partial<
  Pick<ErrorOptions, "message" | "code" | "why" | "fix" | "link" | "data">
>;

export interface LoggerOptions extends EvlogConfig {
  /** Development-only file output. Defaults to five files of approximately 10 MiB each. */
  persistence?: false | Partial<FsConfig>;
  /** Include native validation details only when NODE_ENV and the logger are in development. */
  rawValidationErrors?: boolean;
  errors?: Partial<Record<FrameworkError, FrameworkFields>>;
}

const defaults = {
  NOT_FOUND: { status: 404, message: "Not found" },
  PARSE: { status: 400, message: "Malformed request" },
  UNKNOWN: { status: 500, message: "Internal server error" },
};

// evlog captures request metadata at creation, independently of logger.set().
// Keep it empty until the response determines whether the request is safe to
// identify. Match route filters and service overrides against the real path.
function requestLogger(request: Request, middleware: BaseEvlogOptions, raw: boolean) {
  const pathname = new URL(request.url).pathname;
  const service = getServiceForPath(pathname, middleware.routes);
  const metadata: { path: string; requestId: string } = {
    path: "/",
    requestId: crypto.randomUUID(),
  };
  const options: MiddlewareLoggerOptions = {
    ...middleware,
    method: request.method,
    ...metadata,
    include: undefined,
    exclude: shouldLog(pathname, middleware.include, middleware.exclude) ? undefined : ["**"],
    routes: service ? { "**": { service } } : undefined,
    keep(ctx) {
      ctx.path = metadata.path;
      return middleware.keep?.(ctx);
    },
    enrich(ctx) {
      if (ctx.request) Object.assign(ctx.request, metadata);
      return middleware.enrich?.(ctx);
    },
  };
  const state = createMiddlewareLogger(options);
  let failure: RequestFailure | undefined;
  return {
    logger: state.logger,
    validated: false,
    record(error: unknown, code: unknown, logged?: Error) {
      failure = { error, code, logged };
    },
    finish(status: number, route: string | undefined, error: unknown) {
      // The dynamic handler calls Forms' toResponse() before any error hooks.
      if (!failure && error) failure = { error };
      const validation =
        failure && validationDiagnostic(failure, { raw, status, validated: this.validated });
      if (validation) {
        metadata.path = route || "/";
        state.logger.error(validation);
      } else {
        if (failure?.logged) state.logger.error(failure.logged);
        metadata.path = pathname;
        metadata.requestId = request.headers.get("x-request-id") || metadata.requestId;
        options.headers = extractSafeHeaders(request.headers);
      }
      state.logger.set(metadata);
      return state.finish({ status });
    },
  };
}

/** Configure once, then reuse this plugin on the main app and its route modules. */
export function logger({ persistence, errors, rawValidationErrors, ...input }: LoggerOptions = {}) {
  const options = defineEvlog(input);
  const environment = options.environment ?? options.env?.environment ?? process.env.NODE_ENV;
  const fileDrain =
    persistence !== false && environment !== "production"
      ? developmentDrain({
          ...(process.env.LOG_DIR ? { dir: process.env.LOG_DIR } : {}),
          ...persistence,
        })
      : undefined;
  const drain = options.drain;
  const config = {
    ...options,
    drain: fileDrain
      ? async (ctx: DrainContext) => {
          await fileDrain(ctx);
          await drain?.(ctx);
        }
      : drain,
  };
  initLogger(toLoggerConfig(config));
  const middleware = toMiddlewareOptions(config);
  const raw =
    rawValidationErrors === true &&
    process.env.NODE_ENV === "development" &&
    environment === "development";
  const requests = new WeakMap<Request, ReturnType<typeof requestLogger>>();

  return (
    new Elysia({ name: "prinpo:logger" })
      .onRequest(({ request }) => {
        requests.set(request, requestLogger(request, middleware, raw));
      })
      .derive({ as: "global" }, ({ request }) => {
        const state = requests.get(request);
        if (!state) throw new Error("Register logger on the main Elysia instance before routes");
        return { log: state.logger, apiError };
      })
      .onBeforeHandle({ as: "global" }, ({ request }) => {
        const state = requests.get(request);
        if (state) state.validated = true;
      })
      // Low-level registration keeps response-producing hooks out of success inference.
      .onError(({ request, error, code, set }) => {
        const state = requests.get(request);
        if (error instanceof ElysiaCustomStatusResponse) {
          state?.record(error, code);
          return error;
        }
        if (EvlogError.isEvlogError(error)) {
          state?.record(error, code, error);
          set.status = error.status;
          return apiErrorResponse(error, set.headers);
        }
        if (code === "VALIDATION" || error instanceof InvalidFileType) {
          state?.record(error, code, error instanceof Error ? error : undefined);
          return;
        }
        const category: FrameworkError =
          code === "NOT_FOUND" ? "NOT_FOUND" : code === "PARSE" ? "PARSE" : "UNKNOWN";
        const mapped = createError({
          ...defaults[category],
          ...errors?.[category],
          cause: error instanceof Error ? error : new Error(format(error)),
        });
        state?.record(error, code, mapped);
        set.status = mapped.status;
        return Response.json(publicError(mapped), { status: mapped.status });
      })
      .as("global")
      .onAfterResponse({ as: "global" }, async (context) => {
        const { request, responseValue, set, route } = context;
        const state = requests.get(request);
        requests.delete(request);
        // Elysia applies set.status to a 200 Response; an explicit non-200 Response wins.
        const status =
          responseValue instanceof Response && responseValue.status !== 200
            ? responseValue.status
            : elysiaStatus(set.status ?? 200).code;
        await state?.finish(status, route, "error" in context ? context.error : undefined);
      })
  );
}
