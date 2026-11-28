import { reportError } from "./monitoring.js";

/** Waits between tries (ms): a worker that fails to load is usually a passing network blip. */
export const REGISTER_RETRIES_MS = [2000, 10_000, 30_000];

/**
 * Registers the service worker once the page has loaded, and tries again, softly, if
 * `sw.js` does not come (a dropped connection, a deploy replacing the file). After the
 * last try it reports why to Better Stack; a worker that never loads is not an error the
 * user sees, but we want to know.
 */
export function registerWorker(win: Window = window) {
  if (!("serviceWorker" in win.navigator)) return;
  const sw = win.navigator.serviceWorker;
  const attempt = (n: number) => {
    sw.register("/sw.js", { scope: "/" }).catch((e: unknown) => {
      const wait = REGISTER_RETRIES_MS.at(n);
      if (wait !== undefined) {
        win.setTimeout(() => {
          attempt(n + 1);
        }, wait);
        return;
      }
      reportError(e, { where: "service-worker-register", tries: String(n + 1) });
    });
  };
  const start = () => {
    attempt(0);
  };
  if (win.document.readyState === "complete") start();
  else win.addEventListener("load", start);
}
