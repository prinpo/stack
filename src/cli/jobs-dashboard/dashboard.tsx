import { createRoot } from "react-dom/client";

import { Dashboard } from "./app";
import { sessionToken } from "./use-dashboard";

createRoot(document.getElementById("root")!).render(<Dashboard token={sessionToken()} />);
