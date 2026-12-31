import { demoData } from "./demo.js";
import { isTestDemo, pruebasData } from "./demoPruebas.js";
import { zonedInstant } from "./engine.js";
import type { AppData, CheckIn } from "./model.js";
import { pendingConfirmations, weekStart } from "./planning.js";
import { reducer } from "./storeRecords.js";
import { habitsAsRoutines, markLegacyStudy } from "./subjects.js";

const STORAGE_KEY = "critical.demo.v2";

/** Demos saved before the study mark: migrated once, on the first load. */
const LEGACY_STORAGE_KEY = "critical.demo.v1";

export function loadDemo(now: number): AppData {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw) return habitsAsRoutines(JSON.parse(raw) as AppData);
    const legacy = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY);
    if (legacy) {
      const data = habitsAsRoutines(markLegacyStudy(JSON.parse(legacy) as AppData));
      try {
        globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(data));
        // Only once the new copy is stored does the old one go.
        globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
      } catch {
        // Full storage: use the migrated data now and try again on the next load.
      }
      return data;
    }
  } catch {
    // Storage blocked or corrupt: start fresh.
  }
  return seedHistory(isTestDemo() ? pruebasData(now) : demoData(now), now);
}

/**
 * Plans the demo week from Monday morning, then catches up to `now` marking all
 * but the last two past blocks as done, so there is history and a short inbox.
 */
export function seedHistory(data: AppData, now: number): AppData {
  const tz = data.settings.timezone;
  const monday = zonedInstant(tz, weekStart(tz, now), 7 * 60);
  if (monday >= now) return data;
  const caught = reducer(reducer(data, { type: "refresh", now: monday }), { type: "refresh", now });
  const past = pendingConfirmations(caught, now).slice(0, -2);
  const checkIns: CheckIn[] = past.map((b) => ({
    id: `seed-${b.id}`,
    blockId: b.id,
    taskId: b.taskId,
    status: "done",
    minutesDone: (b.end - b.start) / 60_000,
    unitIds: [],
    createdAt: b.end,
  }));
  // Planned again with that history: the seed is already a fixed point of «refresh».
  return reducer({ ...caught, checkIns }, { type: "refresh", now });
}

/** Stores the demo; false if the browser refused (full or blocked storage). */
export function saveDemo(data: AppData): boolean {
  try {
    // Reading `localStorage` itself throws where the browser blocks storage.
    const storage = globalThis.localStorage;
    if (!storage) return false;
    const json = JSON.stringify(data);
    try {
      storage.setItem(STORAGE_KEY, json);
      storage.removeItem(LEGACY_STORAGE_KEY);
      return true;
    } catch {
      // A not-yet-migrated old copy may be what fills the storage. The data in hand is
      // already migrated, so the old copy makes room; if even that is not enough, it
      // goes back, so there is always one stored copy.
      const old = storage.getItem(LEGACY_STORAGE_KEY);
      if (old === null) return false;
      storage.removeItem(LEGACY_STORAGE_KEY);
      try {
        storage.setItem(STORAGE_KEY, json);
        return true;
      } catch {
        storage.setItem(LEGACY_STORAGE_KEY, old);
        return false;
      }
    }
  } catch {
    return false;
  }
}

export function resetDemo(): void {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY);
    globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // ignore
  }
}
