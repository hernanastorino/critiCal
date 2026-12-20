/**
 * Which look the app wears (SPEC §19): «Clásica», the one that was in production, or
 * «Liquid Glass». Kept per device, like the text size: it is how this screen looks, not data.
 * The look is a single attribute on <html> (`data-ui="glass"`); every rule of glass.css hangs
 * from it, so without it the app is exactly the classic one.
 */
export type Ui = "legacy" | "glass";

export const UI_KEY = "critical.ui";
// eslint-disable-next-line no-unused-vars -- a parameter name in a function type
type Listener = (ui: Ui) => void;
const listeners = new Set<Listener>();

/** What this device chose; the classic look until it chooses another. */
export function getUi(): Ui {
  try {
    return localStorage.getItem(UI_KEY) === "glass" ? "glass" : "legacy";
  } catch {
    // Storage blocked (a private window): the classic look.
    return "legacy";
  }
}

/** Puts the look on the page, before the first paint and on every change. */
export function applyUi(ui: Ui = getUi()): void {
  const root = document.documentElement;
  if (ui === "glass") root.dataset.ui = "glass";
  else delete root.dataset.ui;
}

/** Switches the look at once and remembers it on this device. */
export function setUi(ui: Ui): void {
  try {
    if (ui === "glass") localStorage.setItem(UI_KEY, "glass");
    else localStorage.removeItem(UI_KEY);
  } catch {
    // Not kept, but it still changes now.
  }
  applyUi(ui);
  for (const l of listeners) l(ui);
}

/** Called with the new look each time it changes (here or in another tab). */
export function onUi(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Another tab of the app switched: this one follows.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== UI_KEY && e.key !== null) return;
    const ui = getUi();
    applyUi(ui);
    for (const l of listeners) l(ui);
  });
}
