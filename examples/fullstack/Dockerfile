# BuildKit, from the repository root.
FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY examples/fullstack/package.json ./examples/fullstack/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY src ./src
COPY scripts/generate-database-exports.ts ./scripts/
COPY examples/fullstack ./examples/fullstack
RUN bun --no-env-file scripts/generate-database-exports.ts
WORKDIR /app/examples/fullstack
RUN --network=none bun run stack build --standalone --strict-tracing --max-size 80MB

FROM oven/bun:1.5.0-slim AS standalone
WORKDIR /app
# Fresh named volumes inherit the owner of the mount point.
RUN mkdir /data && chown bun:bun /data
COPY --from=build /app/examples/fullstack/dist/standalone/ ./
ENV NODE_ENV=production HOST=0.0.0.0 LOG_DIR=/tmp/stack-logs
USER bun
RUN --network=none bun --no-env-file ./node_modules/.bin/stack verify --standalone
EXPOSE 3000
ENTRYPOINT ["bun", "--no-env-file", "./node_modules/.bin/stack"]

# Optional one-shot job. Native db migrate uses the source config and migration directory.
FROM standalone AS database
COPY --from=build /app/examples/fullstack/drizzle.config.ts ./
COPY --from=build /app/examples/fullstack/src/env-gen/server.ts ./src/env-gen/
COPY --from=build /app/examples/fullstack/migrations ./migrations
CMD ["db", "migrate", "--env", "production"]

FROM standalone AS runtime
CMD ["start"]
