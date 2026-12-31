# Localize public API errors by code

A static application error code determines HTTP status. Server catalogs supply localized `message`, `why`, `fix` and `link`. Callers supply public `data`. Preserve the [typed Eden error envelope](0007-declare-structured-failures-through-route-return-types.md).

Return request-locale text to clients and log the default-locale message for consistent searches. Built-in Auth and framework failures remain outside this contract.
