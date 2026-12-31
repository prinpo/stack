# Complete request logs after the final response

The native evlog plugin can emit before Elysia finalizes error handling, SPA fallback or raw responses. Stack's adapter uses the evlog toolkit to retain the original diagnostics and emit the final HTTP status. Stream completion and cancellation are outside this lifecycle.
