import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { watchRootFontSize } from "./fontCap.js";
import { startMonitoring } from "./monitoring.js";
import { registerWorker } from "./registerWorker.js";
import "./styles.css";
import { watchUpdates } from "./updates.js";

// iOS ignores user-scalable=no for pinch gestures; block them so the app never
// zooms away from its content.
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// The text follows the system size, up to a cap.
watchRootFontSize();

void startMonitoring();
// A start that failed offline tries again when the connection is back.
window.addEventListener("online", () => void startMonitoring());
watchUpdates();
registerWorker();

const root = document.getElementById("root");
if (!root) throw new Error("#root missing");
createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
