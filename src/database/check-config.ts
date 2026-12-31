import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { databaseConfig, migrationsDirectory } from "./files";

// Kit creates its output directory even during --explain. Never create it in the application.
const { default: config } = await import(pathToFileURL(resolve(databaseConfig)).href);
if (resolve(config.out) !== resolve(migrationsDirectory))
  throw new Error('Database config must use out: "./migrations".');
export default { ...config, out: process.env._STACK_CHECK_OUT };
