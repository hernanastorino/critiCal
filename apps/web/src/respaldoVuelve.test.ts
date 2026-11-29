import { describe, expect, it } from "vitest";
import { exportJson, parseBackup, withReadable } from "./backup.js";
import { rowsToData } from "./data.js";
import { emptyData, TIMEZONE } from "./demo.js";
import { zonedInstant } from "./engine.js";
import type { AppData } from "./model.js";
import type { Row } from "./testingDb.js";

// Un respaldo que la app bajó siempre se puede volver a cargar (SPEC §18.27). Propiedad:
// filas que la base acepta (sus CHECKs, a propósito en los bordes y al azar) -> datos ->
// exportar -> importar, sin error. Con fecha fija y con la real.

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Un generador con semilla fija (mulberry32): los mismos casos en cada corrida. */
function seeded(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => {
    const v = xs.at(int(0, xs.length - 1));
    if (v === undefined) throw new Error("lista vacía");
    return v;
  };
  return { int, pick, chance: (p: number) => next() < p };
}

const COLORS = ["red", "#fff", "#12AB3f", "rgb(1,2,3)", "javascript:x", "", "#GGGGGG", " #FF8A00"];
// Los bordes que la base acepta después de §18.27.
const EDGE_ACTIVITY = [1, 60, 1440];
const iso = (ms: number) => new Date(ms).toISOString();

type Rand = ReturnType<typeof seeded>;

function activityRow(r: Rand, i: number): Row {
  const max = r.pick(EDGE_ACTIVITY);
  const start = r.int(0, 1000);
  const hasPreferred = r.chance(0.5);
  return {
    id: uuid(100 + i),
    name: `Materia ${i}`,
    color: r.chance(0.5) ? r.pick(COLORS) : "#0A72FF",
    academic: r.chance(0.5),
    max_session_minutes: max,
    min_block_minutes: r.int(1, max),
    preferred_start: hasPreferred ? start : null,
    preferred_end: hasPreferred ? r.int(start + 1, 1440) : null,
    kind: "materia",
    study_minutes: r.pick([null, 1, 1440]),
    break_minutes: r.pick([null, 0, 1440]),
    aliases: [],
  };
}

function taskRow(r: Rand, i: number, j: number, now: number): Row {
  return {
    id: uuid(1000 + i * 10 + j),
    activity_id: uuid(100 + i),
    title: `Tarea ${i}.${j}`,
    kind: r.pick(["deliverable", "habit"]),
    deadline: r.chance(0.7)
      ? iso(r.pick([Date.UTC(2000, 0, 1), now + 86_400_000, Date.UTC(2099, 11, 30)]))
      : null,
    estimate_minutes: r.pick([0, 30, 100_000]),
    min_minutes: r.pick([0, 15]),
    session_minutes: r.pick([null, 1, 1440]),
    sessions_per_week: r.pick([null, 1, 168]),
    max_per_day_minutes: r.pick([null, 1, 1440]),
    priority: r.int(1, 3),
    status: r.pick(["active", "done", "dropped"]),
    source_role: r.pick([null, "parcial", "entrega", "presentacion"]),
    skip_until: r.chance(0.3) ? iso(Date.UTC(1900, 0, 1)) : null,
    ended_at: r.chance(0.3) ? iso(Date.UTC(9999, 11, 31)) : null,
  };
}

function unitRow(r: Rand, taskId: string, n: number, k: number, now: number): Row {
  return {
    id: uuid(n),
    task_id: taskId,
    title: `Parte ${k}`,
    estimate_minutes: r.pick([1, 60_000, r.int(1, 600)]),
    position: k,
    done_at: r.chance(0.3) ? iso(now) : null,
  };
}

function eventRow(r: Rand, i: number, now: number): Row {
  const start = now + r.int(0, 30) * 86_400_000;
  return {
    source: r.pick(["google", "icloud"]),
    external_id: `ev${i}`,
    title: `Evento ${i}`,
    start_at: iso(start),
    end_at: iso(start + r.pick([60_000, 3_600_000, 366 * 86_400_000])),
    busy: true,
    all_day: false,
  };
}

function rows(seed: number, now: number) {
  const r = seeded(seed);
  const activities: Row[] = [];
  const tasks: Row[] = [];
  const units: Row[] = [];
  const events: Row[] = [];
  const count = r.int(1, 6);
  for (let i = 0; i < count; i++) {
    activities.push(activityRow(r, i));
    for (let j = 0; j < r.int(0, 3); j++) {
      const task = taskRow(r, i, j, now);
      tasks.push(task);
      for (let k = 0; k < r.int(0, 2); k++) {
        units.push(unitRow(r, String(task.id), 5000 + i * 100 + j * 10 + k, k, now));
      }
    }
  }
  for (let i = 0; i < r.int(0, 4); i++) events.push(eventRow(r, i, now));
  return { activities, tasks, units, events };
}

const settings: Row = { user_id: ME, data: {}, state: {} };

function data(seed: number, now: number): AppData {
  const { activities, tasks, units, events } = rows(seed, now);
  return {
    ...rowsToData({
      settings,
      activities,
      tasks,
      units,
      checkIns: [],
      events,
      overrides: [],
      blocks: [],
    }),
    owner: ME,
  };
}

const FIXED = zonedInstant(TIMEZONE, "2026-11-28", 10 * 60);

describe.each([
  ["con fecha fija", () => FIXED],
  ["con la fecha real", () => Date.now()],
])("lo que la base acepta se baja y se vuelve a cargar (%s)", (_label, clock) => {
  it("200 cuentas al azar: exportar -> importar no da error", () => {
    const now = clock();
    for (let seed = 1; seed <= 200; seed++) {
      const text = exportJson(withReadable(data(seed, now)), now);
      const read = parseBackup(text, { account: ME });
      expect("error" in read ? `semilla ${seed}: ${read.error}` : "", "ok").toBe("");
    }
  });

  it("un color que no es #rrggbb queda como uno válido y se avisa", () => {
    const now = clock();
    const base = data(7, now);
    const wrong: AppData = {
      ...base,
      activities: base.activities.map((a, i) => ({ ...a, color: i === 0 ? "red" : a.color })),
    };
    const read = parseBackup(exportJson(withReadable(wrong), now), { account: ME });
    if ("error" in read) throw new Error(read.error);
    for (const a of read.data.activities) expect(a.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(read.dropped?.at(0)).toMatch(/colores de materias/);
  });

  it("un evento imposible o una fecha de 2099 no hacen inservible el respaldo", () => {
    const now = clock();
    const base = emptyData();
    const withOdd: AppData = {
      ...base,
      activities: [
        {
          id: uuid(1),
          name: "M",
          color: "#0A72FF",
          academic: true,
          maxSessionMinutes: 120,
          minBlockMinutes: 60,
        },
      ],
      tasks: [
        {
          id: uuid(2),
          activityId: uuid(1),
          title: "T",
          kind: "deliverable",
          deadline: Date.UTC(2099, 5, 1),
          estimateMinutes: 60,
          minMinutes: 30,
          priority: 2,
          status: "active",
          units: [],
        },
      ],
      events: [
        {
          id: "google:c|largo",
          title: "Dos años",
          start: now,
          end: now + 800 * 86_400_000,
          busy: true,
          source: "google",
        },
      ],
    };
    const read = parseBackup(exportJson(withReadable(withOdd), now));
    expect(read).toHaveProperty("data");
  });
});
