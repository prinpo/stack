# Declare structured failures through route return types

Return `apiError(...)` from routes so Eden infers a native Elysia status response. Internally it throws through evlog because a plain throw infers `never` and hides the failure branch.

The serializer must honor the declared status and public body. Rely on TypeScript without extra backend validation. Explicit response schemas or error handlers can override the contract. Client guards validate separately.
