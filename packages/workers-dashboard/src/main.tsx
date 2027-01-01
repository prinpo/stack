import { createRoot } from "react-dom/client";

import { ApiProvider, captureSession } from "./client";
import { Dashboard } from "./features/dashboard";

captureSession();
createRoot(document.getElementById("root")!).render(
  <ApiProvider>
    <Dashboard />
  </ApiProvider>,
);
