// jsdom has no IndexedDB; the app keeps its offline copy there.
import "fake-indexeddb/auto";

// A full sync with planning can pass a second on a slow CI runner.
import { configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });

// What was typed in Ajustes outlives its sheet: one test's drafts must not reach the next.
import { afterEach } from "vitest";
import { clearDrafts, setDraftScope } from "./drafts.js";

afterEach(() => {
  clearDrafts();
  // Each account's drafts live under its own key: none stays for the next test.
  for (const k of Object.keys(globalThis.localStorage ?? {})) {
    if (k.startsWith("critical.drafts") || k.startsWith("critical.settingsPage")) {
      globalThis.localStorage?.removeItem(k);
    }
  }
  setDraftScope("demo");
});
