FROM oven/bun:1.5.0-slim AS unpack
ARG VERSION
WORKDIR /build
COPY prinpo-workers-dashboard-${VERSION}.tgz service.tgz
RUN tar -xzf service.tgz && test "$(bun --no-env-file package/dist/workers-dashboard.js --version)" = "$VERSION"

FROM oven/bun:1.5.0-slim
ARG VERSION
LABEL org.opencontainers.image.title="@prinpo/workers-dashboard" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/prinpo/stack"
WORKDIR /app
COPY --from=unpack /build/package/ ./
USER bun
EXPOSE 7085
HEALTHCHECK --interval=30s --timeout=8s --start-period=5s --retries=3 CMD ["bun", "--no-env-file", "-e", "const local='http://127.0.0.1:'+(process.env.WORKERS_PORT||7085); const host=new URL(process.env.WORKERS_ORIGIN||local).host; if (!(await fetch(local+'/ready',{headers:{host}})).ok) process.exit(1)"]
ENTRYPOINT ["bun", "--no-env-file", "/app/dist/workers-dashboard.js"]
