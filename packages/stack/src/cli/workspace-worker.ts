import { pathToFileURL } from "node:url";

// Worker entries await startJobsWorker, including application setup.
const [entry] = process.argv.splice(2, 1);
process.argv[1] = entry;
await import(pathToFileURL(entry).href);
process.send?.("stack:worker-ready");
