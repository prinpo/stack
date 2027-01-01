import { loadServerEnv } from "../env/server";
import { validateSourceDatabaseConfig } from "./startup";

await loadServerEnv({ client: false });
await validateSourceDatabaseConfig();
