import { stack, stackTooling } from "@prinpo/stack/vite";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

import { generate } from "./scripts/generate";

export default defineConfig({
  ...stackTooling(),
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: [
    {
      name: "site:guides",
      configResolved() {
        generate();
      },
    },
    stack(),
    tailwindcss(),
  ],
  server: { port: 5194, strictPort: true },
  test: {
    pool: "threads",
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["scripts/**/*.test.ts"],
  },
});
