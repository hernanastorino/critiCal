import { describe, expect, it } from "vitest";
import { AgentError, overview } from "./agent.js";
import { TOOLS } from "./agentTools.js";
import { demoData, emptyData } from "./demo.js";
import type { AppData } from "./model.js";
import { progress } from "./planning.js";
import { reducer } from "./store.js";
import { studyOf } from "./subjects.js";

// A Wednesday, 10:00 in Montevideo.
const NOW = Date.UTC(2027, 2, 10, 13);
const run = (data: AppData, tool: string, args: Record<string, unknown>, now = NOW) => {
  const change = TOOLS.get(tool)?.change;
  if (!change) throw new Error(`no ${tool}`);
  return change(data, args, now);
};

const start = () =>
  run({ ...emptyData(), owner: "u1" }, "crear_materia", { nombre: "Análisis de Datos" });
const withParcial = () =>
  run(start(), "guardar_evaluacion", {
    materia: "análisis de datos",
    titulo: "Parcial 1",
    tipo: "parcial",
    fecha: "2027-04-20",
    temas: [
      { titulo: "Regresión", minutos: 120, peso: 40 },
      { titulo: "Clustering", minutos: 90 },
    ],
  });
const parcial = (d: AppData) => {
  const t = d.tasks.find((x) => x.title === "Parcial 1");
  if (!t) throw new Error("no parcial");
  return t;
};
const unit = (d: AppData, title: string) => {
  const u = parcial(d).units.find((x) => x.title === title);
  if (!u) throw new Error(`no ${title}`);
  return u;
};
const left = (d: AppData, id: string, now = NOW) =>
  progress(d, now).find((p) => p.task.id === id)?.remainingMinutes;

describe("evaluations", () => {
  it("creates a parcial with its topics and plans it", () => {
    const d = withParcial();
    expect(parcial(d)).toMatchObject({ exam: true, estimateMinutes: 210, minMinutes: 126 });
    expect(overview(d, NOW).evaluaciones).toMatchObject([
      { materia: "Análisis de Datos", fecha: "2027-04-20 08:00", tipo: "parcial" },
    ]);
    expect(d.plan.some((b) => b.taskId === parcial(d).id)).toBe(true);
  });

  it("merges new material without losing what is done", () => {
    let d = withParcial();
    d = run(d, "registrar_estudio", {
      sesiones: [
        { evaluacion_id: parcial(d).id, minutos: 120, temas_hechos: [unit(d, "Regresión").id] },
      ],
    });
    const later = NOW + 60_000;
    d = run(
      d,
      "guardar_evaluacion",
      {
        id: parcial(d).id,
        temas: [
          { titulo: "clustering", minutos: 60 },
          { titulo: "PCA", minutos: 45 },
        ],
      },
      later,
    );
    expect(parcial(d).units.map((u) => [u.title, u.estimateMinutes, !!u.doneAt])).toEqual([
      ["Regresión", 120, true],
      ["clustering", 60, false],
      ["PCA", 45, false],
    ]);
    expect(parcial(d)).toMatchObject({ exam: true, estimateMinutes: 225 });
    expect(left(d, parcial(d).id, later)).toBe(105);
  });

  it("changes only the date when only the date comes", () => {
    const d = withParcial();
    const e = run(d, "guardar_evaluacion", { id: parcial(d).id, fecha: "2027-04-27" });
    expect(parcial(e)).toMatchObject({ minMinutes: 126, units: parcial(d).units });
    expect(overview(e, NOW).evaluaciones.at(0)?.fecha).toBe("2027-04-27 08:00");
  });

  it("refuses what would duplicate, lose work or make no sense", () => {
    const d = withParcial();
    const id = parcial(d).id;
    const same = { materia: "Análisis de Datos", titulo: "parcial 1", tipo: "parcial" };
    expect(() => run(d, "guardar_evaluacion", { ...same, fecha: "2027-04-20" })).toThrow(id);
    const bad = [
      { ...same, titulo: "Otro", fecha: "2027-02-30" },
      { ...same, titulo: "Otro", materia: "Nada", fecha: "2027-04-20" },
      { id, hora: "8", fecha: "2027-04-20" },
      { id, minutos: 100 },
      { id, temas: [{ titulo: "Sin minutos" }] },
      { id, temas: [{ titulo: "x", minutos: -5 }] },
      { id, quitar_temas: ["nope"] },
    ];
    for (const args of bad) expect(() => run(d, "guardar_evaluacion", args)).toThrow(AgentError);
    const done = run(d, "registrar_estudio", {
      sesiones: [{ evaluacion_id: id, minutos: 10, temas_hechos: [unit(d, "Regresión").id] }],
    });
    expect(() =>
      run(done, "guardar_evaluacion", { id, quitar_temas: [unit(d, "Regresión").id] }),
    ).toThrow(/hecho/);
  });
});

describe("study", () => {
  it("logs several weekly sessions at once, closing topics of the parcial", () => {
    let d = run(withParcial(), "estudio_semanal", {
      materia: "Análisis de Datos",
      minutos_por_semana: 180,
    });
    const materia = d.activities.find((a) => a.name === "Análisis de Datos");
    const study = materia && studyOf(d, materia);
    if (!study) throw new Error("no study");
    const before = left(d, study.id) ?? 0;
    d = run(d, "registrar_estudio", {
      sesiones: [
        { materia: "Análisis de Datos", minutos: 40, temas_hechos: [unit(d, "Regresión").id] },
        {
          materia: "Análisis de Datos",
          minutos: 30,
          temas_avance: [{ id: unit(d, "Clustering").id, porcentaje: 50 }],
        },
      ],
    });
    // Both sessions stand: none replaced the other.
    expect(before - (left(d, study.id, NOW + 5000) ?? 0)).toBe(70);
    expect(unit(d, "Regresión").doneAt).toBeTruthy();
    expect(unit(d, "Clustering (avance)")).toMatchObject({ estimateMinutes: 45 });
    expect(unit(d, "Clustering")).toMatchObject({ estimateMinutes: 45 });
    expect(unit(d, "Clustering").doneAt).toBeUndefined();
    expect(left(d, parcial(d).id, NOW + 5000)).toBe(45);
  });

  it("answers a block of the plan instead of logging it apart", () => {
    const d = reducer(demoData(NOW), { type: "refresh", now: NOW });
    const block = d.plan
      .filter((b) => b.start > NOW)
      .sort((a, b) => a.start - b.start)
      .at(0);
    if (!block) throw new Error("no block");
    const later = block.end + 60_000;
    expect(() => run(d, "registrar_estudio", { sesiones: [{ bloque_id: block.id }] })).toThrow(
      /no empezó/,
    );
    const seen = reducer(d, { type: "refresh", now: later });
    expect(overview(seen, later).sin_confirmar.map((b) => b.bloque_id)).toContain(block.id);
    const e = run(seen, "registrar_estudio", { sesiones: [{ bloque_id: block.id }] }, later);
    expect(overview(e, later).sin_confirmar.map((b) => b.bloque_id)).not.toContain(block.id);
    expect(e.checkIns.find((c) => c.blockId === block.id)?.status).toBe("done");
  });

  it("needs one place for each session and refuses a topic already done", () => {
    const d = withParcial();
    const id = parcial(d).id;
    const topic = unit(d, "Regresión").id;
    for (const s of [
      { minutos: 30 },
      { evaluacion_id: id, materia: "Análisis de Datos", minutos: 30 },
      { materia: "Análisis de Datos", minutos: 30 },
      { evaluacion_id: id },
      { evaluacion_id: id, minutos: 5, temas_hechos: ["nope"] },
    ])
      expect(() => run(d, "registrar_estudio", { sesiones: [s] })).toThrow(AgentError);
    const once = { sesiones: [{ evaluacion_id: id, minutos: 30, temas_hechos: [topic] }] };
    const done = run(d, "registrar_estudio", once);
    expect(() => run(done, "registrar_estudio", once, NOW + 60_000)).toThrow(/ya estaba hecho/);
    const open = run(done, "reabrir_temas", { temas: [topic] }, NOW + 60_000);
    expect(unit(open, "Regresión").doneAt).toBeUndefined();
  });
});

it("undoes only the change it names", () => {
  const d = withParcial();
  const label = overview(d, NOW).ultimo_cambio;
  expect(label).toBeTruthy();
  expect(() => run(d, "deshacer", { cambio: "otra cosa" })).toThrow(AgentError);
  const back = run(d, "deshacer", { cambio: label });
  expect(back.tasks.some((t) => t.title === "Parcial 1" && t.status === "active")).toBe(false);
});
