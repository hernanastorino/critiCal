import { describe, expect, it } from "vitest";
import { AgentError, afterChange, overview } from "./agent.js";
import { TOOLS } from "./agentTools.js";
import { SECTION_NAMES } from "./agentView.js";
import { demoData, emptyData } from "./demo.js";
import type { AppData, AppEvent } from "./model.js";
import { isPinned } from "./planning.js";
import { reducer, seedHistory } from "./store.js";

// Thursday 24 December 2026, 10:00 in Montevideo.
const NOW = Date.UTC(2026, 11, 24, 13);
const HOUR = 3_600_000;
type Args = Record<string, unknown>;

const run = (data: AppData, tool: string, args: Args = {}, now = NOW) => {
  const change = TOOLS.get(tool)?.change;
  if (!change) throw new Error(`no ${tool}`);
  return change(data, args, now);
};
/** What an assistant reads: plain JSON. */
type Row = Record<string, unknown>;
const see = (data: AppData, args: Args, now = NOW) => {
  const read = TOOLS.get("ver")?.read;
  if (!read) throw new Error("no ver");
  return JSON.parse(JSON.stringify(read(data, args, now))) as Row;
};
const section = (d: AppData, name: string, now = NOW) =>
  new Map(Object.entries(see(d, { secciones: [name] }, now))).get(name);
/** The rows of a section, or of a list inside it. */
const rows = (d: AppData, name: string, key?: string) => {
  const s = section(d, name);
  const list = key ? new Map(Object.entries(s as Row)).get(key) : s;
  return list as Row[];
};

const empty = (): AppData => ({ ...emptyData(), owner: "u1" });
const event = (over: Partial<AppEvent> = {}): AppEvent => ({
  id: "google:e1",
  source: "google",
  title: "Dentista",
  location: "Av. Italia 1234",
  start: NOW + 26 * HOUR,
  end: NOW + 27 * HOUR,
  busy: true,
  ...over,
});
const gym = (d = empty()) => run(d, "guardar_rutina", { nombre: "Gym", veces: 3, minutos: 90 });
const gymTask = (d: AppData) => {
  const t = d.tasks.find((x) => x.kind === "habit" && !x.study);
  if (!t) throw new Error("no gym");
  return t;
};
const ahead = (d: AppData, id: string, until = Number.POSITIVE_INFINITY) =>
  d.plan.filter((b) => b.taskId === id && b.start > NOW && b.start < until);
const MONDAY = Date.UTC(2026, 11, 28, 3);

describe("routines", () => {
  it("skips only this week, then comes back by itself", () => {
    const d = gym();
    expect(ahead(d, gymTask(d).id, MONDAY).length).toBeGreaterThan(0);
    const off = run(d, "repeticion", { rutina: "gym", accion: "saltear_semana" });
    expect(ahead(off, gymTask(off).id, MONDAY)).toEqual([]);
    expect(overview(off, NOW).rutinas).toMatchObject([
      { nombre: "Gym", estado: "salteada_esta_semana" },
    ]);
    expect(afterChange(d, off, NOW).rutinas).toHaveLength(1);
    const monday = reducer(off, { type: "refresh", now: MONDAY + HOUR });
    expect(monday.plan.some((b) => b.taskId === gymTask(d).id && b.start > MONDAY)).toBe(true);
    const back = run(off, "repeticion", { rutina: "gym", accion: "retomar" });
    expect(ahead(back, gymTask(back).id, MONDAY).length).toBeGreaterThan(0);
  });

  it("pauses, ends and recovers", () => {
    const d = gym();
    const id = gymTask(d).id;
    expect(ahead(run(d, "repeticion", { rutina: id, accion: "pausar" }), id)).toEqual([]);
    const over = run(d, "repeticion", { rutina: id, accion: "terminar" });
    expect(section(over, "rutinas")).toMatchObject([{ estado: "archivada" }]);
    expect(() => run(over, "repeticion", { rutina: id, accion: "pausar" })).toThrow(/archivada/);
    const back = run(over, "estado_tarea", { id, accion: "recuperar" });
    expect(section(back, "rutinas")).toMatchObject([{ estado: "activa" }]);
    const gone = run(d, "repeticion", { rutina: id, accion: "eliminar_con_historial" });
    expect(gone.tasks).toEqual([]);
    const undone = run(gone, "deshacer", { cambio: gone.planHistory?.at(-1)?.label });
    expect(undone.tasks).toHaveLength(1);
  });

  it("edits only what is said, within its hours", () => {
    let d = run(gym(), "guardar_rutina", {
      id: "gym",
      horario: { desde: "17:00", hasta: "21:00", dias: [{ dia: "domingo", no_va: true }] },
    });
    expect(gymTask(d)).toMatchObject({ sessionsPerWeek: 3, sessionMinutes: 90 });
    for (const b of ahead(d, gymTask(d).id)) {
      const h = new Date(b.start - 3 * HOUR);
      expect(h.getUTCHours()).toBeGreaterThanOrEqual(17);
      expect(h.getUTCDay()).not.toBe(0);
    }
    d = run(d, "guardar_rutina", { id: "gym", nombre: "Pesas", minutos: 60 });
    expect(gymTask(d)).toMatchObject({ title: "Pesas", sessionMinutes: 60, minMinutes: 180 });
    expect(d.activities.at(0)?.validHours?.all).toEqual({ start: 1020, end: 1260 });
    d = run(d, "guardar_rutina", { id: "Pesas", sin_horario: true });
    expect(d.activities.at(0)?.validHours).toBeUndefined();
  });

  it("refuses what the form refuses", () => {
    const bad = (args: Args) => () => run(gym(), "guardar_rutina", args);
    expect(bad({ nombre: "gym", veces: 1, minutos: 30 })).toThrow(/Ya hay/);
    expect(bad({ nombre: "Nadar", veces: 8, minutos: 30 })).toThrow(/una por día/);
    expect(bad({ nombre: "Nadar", veces: 7, minutos: 360 })).toThrow(/40 h/);
    expect(bad({ id: "gym", horario: { desde: "17:00", hasta: "18:00" } })).toThrow(/no entra/);
    expect(bad({ id: "yoga" })).toThrow(/No existe la rutina/);
  });
});

describe("the plan", () => {
  it("moves, fixes and releases a block", () => {
    const d = gym();
    const id = gymTask(d).id;
    const block = ahead(d, id).at(0);
    const moved = run(d, "bloques", {
      accion: "mover",
      bloques: [block?.id],
      a: "2026-12-26 16:00",
    });
    const pin = moved.plan.find((b) => isPinned(b));
    expect(pin?.start).toBe(Date.UTC(2026, 11, 26, 19));
    const free = run(moved, "bloques", { accion: "soltar", bloques: [pin?.id] });
    expect(free.plan.some(isPinned)).toBe(false);
    const fixed = run(d, "bloques", { accion: "fijar", bloques: [block?.id] });
    expect(fixed.plan.filter(isPinned)).toHaveLength(1);
    expect(run(d, "bloques", { accion: "reacomodar_semana" }).plan.length).toBeGreaterThan(0);
    const at = (a: string) => () => run(d, "bloques", { accion: "mover", bloques: [block?.id], a });
    expect(at("2026-12-26 04:00")).toThrow(/Fuera de tu horario/);
    expect(at("2026-12-23 16:00")).toThrow(/ya pasó/);
    expect(at("mañana")).toThrow(/AAAA-MM-DD HH:MM/);
  });

  it("adjusts one day and puts it back", () => {
    const d = run(gym(), "ajustar_dia", { fecha: "2026-12-26", me_levanto: "11:00" });
    expect(rows(d, "calendario", "dias_ajustados")).toMatchObject([
      { fecha: "2026-12-26", me_levanto: "11:00" },
    ]);
    expect(() => run(d, "ajustar_dia", { me_levanto: "12:00" })).toThrow(/Todavía no/);
    expect(() =>
      run(d, "ajustar_dia", { fecha: "2026-12-26", me_levanto: "10:00", me_acuesto: "11:00" }),
    ).toThrow(/entre 4 y 22 h/);
    const back = run(d, "ajustar_dia", { fecha: "2026-12-26", volver_a_lo_normal: true });
    expect(back.overrides.find((o) => o.date === "2026-12-26")?.wake).toBeUndefined();
  });

  it("changes a meal of a day", () => {
    const meal = { fecha: "2026-12-26", comida: "almuerzo" };
    const lunch = (d: AppData) =>
      rows(d, "calendario", "comidas").find(
        (m) => m.fecha === meal.fecha && m.comida === meal.comida,
      );
    const d = run(empty(), "comida", { ...meal, accion: "mover", hora: "14:30" });
    expect(lunch(d)?.desde).toBe("2026-12-26 14:30");
    expect(lunch(run(d, "comida", { ...meal, accion: "saltear" }))).toBeUndefined();
    expect(lunch(run(d, "comida", { ...meal, accion: "automatica" }))?.desde).not.toContain(
      "14:30",
    );
    expect(() => run(d, "comida", { ...meal, accion: "mover", hora: "23:00" })).toThrow();
    expect(() => run(d, "comida", { ...meal, accion: "durante_el_evento" })).toThrow(/evento/);
  });
});

describe("materias and evaluations", () => {
  const base = () => run(empty(), "crear_materia", { nombre: "Álgebra" });

  it("edits, hides, joins and deletes a materia", () => {
    let d = run(base(), "editar_materia", {
      materia: "álgebra",
      nombre: "Álgebra II",
      sesion_maxima: 90,
      prefiero: { desde: "09:00", hasta: "12:00" },
      empezar: "7 dias antes",
    });
    expect(section(d, "materias")).toMatchObject([
      { nombre: "Álgebra II", sesion_maxima: 90, prefiero: { desde: "09:00" } },
    ]);
    expect(rows(d, "materias").at(0)?.empezar).toBe("7 dias antes");
    d = run(d, "mover_materia", { materia: "Álgebra II", accion: "anteriores" });
    expect(rows(d, "materias").at(0)?.anterior).toBe(true);
    d = run(d, "mover_materia", { materia: "Álgebra II", accion: "mostrar" });
    expect(rows(d, "materias").at(0)?.anterior).toBe(false);
    d = run(d, "crear_materia", { nombre: "Alg" });
    d = run(d, "mover_materia", { materia: "Alg", accion: "juntar", con: "Álgebra II" });
    expect(section(d, "materias")).toHaveLength(1);
    expect(
      run(d, "mover_materia", { materia: "Álgebra II", accion: "eliminar" }).activities,
    ).toEqual([]);
    expect(() => run(d, "editar_materia", { materia: "Física" })).toThrow(/No existe la materia/);
  });

  it("archives, recovers and sets how an evaluation is planned", () => {
    let d = run(base(), "guardar_evaluacion", {
      materia: "Álgebra",
      titulo: "Parcial",
      tipo: "parcial",
      fecha: "2027-02-20",
      prioridad: 3,
      empezar: "2027-02-01",
      dia_antes_solo_esta: true,
    });
    const id = d.tasks.at(0)?.id;
    expect(section(d, "evaluaciones")).toMatchObject([
      { prioridad: 3, empezar: "2027-02-01", dia_antes_solo_esta: true },
    ]);
    d = run(d, "estado_tarea", { id, accion: "archivar" });
    expect(rows(d, "evaluaciones").at(0)?.estado).toBe("archivada");
    d = run(d, "estado_tarea", { id, accion: "recuperar" });
    expect(rows(d, "evaluaciones").at(0)?.estado).toBe("activa");
    expect(() => run(d, "estado_tarea", { id, accion: "horas_por_defecto" })).toThrow(/detectadas/);
  });
});

describe("places and trips", () => {
  const withHome = () =>
    run({ ...empty(), events: [event()] }, "guardar_lugar", {
      nombre: "Casa",
      direccion: "Rivera 2000, Montevideo",
      es_casa: true,
    });

  it("saves places and how long trips take", () => {
    let d = run(withHome(), "guardar_lugar", { nombre: "Facu", alias: ["FING"] });
    d = run(d, "traslado", {
      accion: "minutos_entre_lugares",
      desde: "Casa",
      hasta: "facu",
      minutos: 25,
    });
    expect(section(d, "lugares")).toMatchObject({
      casa: "Casa",
      minutos_en_auto: [{ desde: "Casa", hasta: "Facu", minutos: 25, a_mano: true }],
    });
    expect(() => run(d, "guardar_lugar", { nombre: "Otra", alias: ["fing"] })).toThrow(
      /otro lugar/,
    );
    expect(() => run(d, "guardar_lugar", { id: "Facu", como_voy: "omnibus" })).toThrow(/direccion/);
    d = run(d, "borrar_lugar", { lugar: "Facu" });
    expect(rows(d, "lugares", "lugares")).toHaveLength(1);
  });

  it("says where an event is or that it needs no trip", () => {
    const d = withHome();
    const about = { evento: "google:e1" };
    const timed = run(d, "traslado", { ...about, accion: "minutos_a_evento", minutos: 20 });
    expect(rows(timed, "lugares", "direcciones")).toMatchObject([
      { direccion: "Av. Italia 1234", minutos: 20 },
    ]);
    const saved = run(timed, "traslado", {
      accion: "direccion_a_lugar",
      direccion: "Av. Italia 1234",
      nombre: "Dentista",
    });
    expect(rows(saved, "lugares", "lugares")).toHaveLength(2);
    const none = run(d, "traslado", { ...about, accion: "evento_sin_traslado" });
    const [text] = rows(none, "lugares", "sin_traslado");
    expect(
      rows(
        run(none, "traslado", { accion: "volver_a_contar", direccion: text }),
        "lugares",
        "sin_traslado",
      ),
    ).toEqual([]);
    expect(() => run(d, "traslado", { accion: "evento_sin_traslado", evento: "x" })).toThrow(
      /No existe el evento/,
    );
  });
});

describe("settings", () => {
  it("changes some days of the week and leaves the rest", () => {
    const d = run(empty(), "mi_semana", {
      dias: ["lunes", "miércoles"],
      me_levanto: "08:30",
      desayuno: "09:00",
    });
    const week = rows(d, "ajustes", "semana");
    expect(week.at(1)).toMatchObject({ dia: "lunes", me_levanto: "08:30" });
    expect(week.at(2)?.me_levanto).toBe(rows(empty(), "ajustes", "semana").at(2)?.me_levanto);
    expect(() => run(d, "mi_semana", { dias: ["lunes"], almuerzo: "05:00" })).toThrow(AgentError);
    expect(() => run(d, "mi_semana", { dias: ["lunes"] })).toThrow(/qué cambiar/);
  });

  it("changes several settings in one step to undo", () => {
    const start = empty();
    const d = run(start, "ajustes", {
      materias_por_dia: 4,
      cuatrimestre_empieza: "2027-03-01",
      cuatrimestre_termina: "2027-07-10",
      feriados_como_domingo: false,
      avisos: { minutos_antes: 30 },
      horas_detectadas: [{ tipo: "entrega", minutos: 300 }],
    });
    expect(section(d, "ajustes")).toMatchObject({
      materias_por_dia: 4,
      cuatrimestre: { start: "2027-03-01", end: "2027-07-10" },
      feriados_como_domingo: false,
      avisos: { minutos_antes: 30 },
      horas_detectadas: { entrega: { estimate: 300 } },
    });
    const back = run(d, "deshacer", { cambio: "cambiar Ajustes" });
    expect((section(back, "ajustes") as Row).materias_por_dia).toBe(
      (section(start, "ajustes") as Row).materias_por_dia,
    );
    expect(() => run(d, "ajustes", { materias_por_dia: 4 })).toThrow(/ya estaba/);
    expect(() =>
      run(d, "ajustes", { cuatrimestre_empieza: "2027-07-01", cuatrimestre_termina: "2027-03-01" }),
    ).toThrow(/después de empezar/);
  });
});

describe("the Bandeja and the rest of the account", () => {
  it("reads every section of a full account", () => {
    const data = seedHistory(demoData(NOW), NOW);
    const all = Object.keys(see(data, { secciones: [...SECTION_NAMES] }));
    expect(all).toEqual(expect.arrayContaining([...SECTION_NAMES]));
    expect(rows(data, "historial", "registros").length).toBeGreaterThan(0);
    expect(() => see(data, { secciones: [] })).toThrow(/secciones/);
    expect(() =>
      see(data, { secciones: ["calendario"], desde: "2026-01-01", hasta: "2026-12-01" }),
    ).toThrow(/92 días/);
  });

  it("answers what it asks, and only that", () => {
    const flexible = event({ title: "Dentista #flex" });
    const calendars = [
      { id: "google:c", source: "google" as const, externalId: "c", name: "Clases" },
    ];
    let d: AppData = { ...empty(), events: [flexible], calendars };
    d = run(d, "responder_bandeja", {
      accion: "mover_evento",
      id: flexible.id,
      a: "2026-12-26 15:00",
    });
    expect(rows(d, "bandeja", "eventos_movidos")).toMatchObject([{ a: "2026-12-26 15:00" }]);
    d = run(d, "responder_bandeja", { accion: "evento_a_su_hora", id: flexible.id });
    expect(rows(d, "bandeja", "eventos_movidos")).toEqual([]);
    d = run(d, "uso_de_calendario", { calendario: "Clases", uso: "ignore" });
    expect(rows(d, "ajustes", "calendarios")).toMatchObject([{ uso: "ignore" }]);
    for (const accion of ["elegir_opcion", "deshacer_decision", "aceptar_cambio", "es_rutina"])
      expect(() => run(d, "responder_bandeja", { accion, id: "x" }), accion).toThrow(AgentError);
  });

  it("chooses an option when not everything fits, and takes it back", () => {
    let d = run(empty(), "crear_materia", { nombre: "Física" });
    d = run(d, "guardar_evaluacion", {
      materia: "Física",
      titulo: "Entrega",
      tipo: "entrega",
      fecha: "2026-12-25",
      minutos: 3000,
      minimo_minutos: 3000,
    });
    const option = rows(d, "bandeja", "opciones").at(0);
    expect(option).toBeDefined();
    const chosen = run(d, "responder_bandeja", { accion: "elegir_opcion", id: option?.id });
    const made = rows(chosen, "bandeja", "decisiones_tomadas").at(0);
    const back = run(chosen, "responder_bandeja", { accion: "deshacer_decision", id: made?.id });
    expect(rows(back, "bandeja", "decisiones_tomadas")).toEqual([]);
  });

  it("gives every tool exactly one way to run", () => {
    for (const [name, t] of TOOLS)
      expect([t.read, t.change, t.server].filter(Boolean), name).toHaveLength(1);
  });
});
