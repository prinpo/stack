// Modified for Prinpo Stack. See src/eden-query/README.md.

import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vite-plus/test";

// Cleans up `render` after each test
afterEach(() => {
  cleanup();
});
