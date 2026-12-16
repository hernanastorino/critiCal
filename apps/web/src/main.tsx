import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { watchRootFontSize } from "./fontCap.js";
import { startMonitoring } from "./monitoring.js";
import { registerWorker } from "./registerWorker.js";
// First: the UI SDK's cascade layer, so every rule of ours wins over its few defaults.
import "@ui-sdk/core/layer.css";
import "./styles.css";

// MUESTRA (no se publica): ?fijos=solido | suave pinta las clases fijas con su materia.
{
  const f = new URLSearchParams(location.search).get("fijos");
  if (f) document.documentElement.dataset.fijos = f;
}

// After styles.css: the Liquid Glass look only adds rules under html[data-ui="glass"].
import "./glass.css";
import { applyUi } from "./ui.js";
import { watchUpdates } from "./updates.js";

// iOS ignores user-scalable=no for pinch gestures; block them so the app never
// zooms away from its content.
for (const type of ["gesturestart", "gesturechange"]) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}

// The look this device chose (SPEC §19), before the first paint so it never flashes.
applyUi();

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
