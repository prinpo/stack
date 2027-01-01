import { RedisClient } from "bun";

export type DashboardStore = {
  prefix: string;
  registry: {
    alias: string;
    name: string;
    telemetry: "stack" | "mixed" | "native";
    concurrency?: number;
    execution?: string;
    definitions?: {
      name: string;
      vendor: string;
      phases: readonly string[];
      defaults: Record<string, unknown>;
    }[];
  }[];
  target: {
    url: string;
    tls?: NonNullable<ConstructorParameters<typeof RedisClient>[1]>["tls"];
    database: number;
    transport: string;
    redisUri: string;
  };
};

// Inspection must never create a producer or reconnect after the request ends.
export function connect(target: DashboardStore["target"]) {
  return new RedisClient(target.url, {
    tls: target.tls,
    autoReconnect: false,
    maxRetries: 0,
    connectionTimeout: 2500,
  });
}

export async function readRedis<T>(
  store: DashboardStore,
  read: (client: RedisClient) => Promise<T>,
) {
  const client = connect(store.target);
  const expired = Promise.withResolvers<never>();
  const timer = setTimeout(() => expired.reject(new Error("Dashboard read timed out")), 5000);
  try {
    return await Promise.race([client.connect().then(() => read(client)), expired.promise]);
  } finally {
    clearTimeout(timer);
    client.close();
  }
}
