// What an assistant (Claude, over `/api/mcp`) can read and change. Pure: every change is one
// of the app's own actions, so the plan, the records and the ↶ stay exactly as if the person
// had done it on the screen.
import { DEFAULTS } from "./calendars.js";
import { type Activity, addDays, localParts, zonedInstant } from "./engine.js";
import {
  dateError,
  ESTIMATE_MINUTES_MAX,
  isBlank,
  NAME_MAX,
  stripInvisible,
  TITLE_MAX,
  UNIT_MINUTES_MAX,
  UNIT_MINUTES_MIN,
  UNITS_PER_TASK_MAX,
} from "./limits.js";
import { type AppData, type AppTask, newId, type Unit } from "./model.js";
import { isRoutine, pendingConfirmations, progress, refreshPlan, shownTotal } from "./planning.js";
import { type Action, type DistributiveOmit, reducer } from "./store.js";
import { sameName, studyOf, subjectsOf } from "./subjects.js";
import { pastSubjectIds } from "./subjectTerm.js";

/** Something the assistant asked for that cannot be done: the text is for it to act on. */
export class AgentError extends Error {}

type Args = Record<string, unknown>;
type Step = DistributiveOmit<Action, "now">;

const MINUTE = 60_000;
const DAY = 1440;

// ---- reading the arguments ----

const given = (x: unknown) => x !== undefined && x !== null;
const arg = (args: Args, key: string) => new Map(Object.entries(args)).get(key);

function text(args: Args, key: string, max: number): string {
  const v = arg(args, key);
  if (typeof v !== "string" || isBlank(v)) throw new AgentError(`Falta «${key}».`);
  return stripInvisible(v).slice(0, max).trim();
}

function minutes(v: unknown, key: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max)
    throw new AgentError(`«${key}» tiene que ser un número entre ${min} y ${max}.`);
  return Math.round(v);
}

function list(args: Args, key: string): Args[] {
  const v = arg(args, key);
  if (!given(v)) return [];
  if (!Array.isArray(v) || v.some((x) => !x || typeof x !== "object"))
    throw new AgentError(`«${key}» tiene que ser una lista.`);
  return v as Args[];
}

function ids(args: Args, key: string): string[] {
  const v = arg(args, key);
  if (!given(v)) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new AgentError(`«${key}» tiene que ser una lista de ids.`);
  return [...new Set(v as string[])];
}

/** A materia by id or by name; never a routine. */
function subject(data: AppData, ref: unknown): Activity {
  const all = subjectsOf(data);
  const found =
    typeof ref === "string"
      ? (all.find((a) => a.id === ref) ?? all.find((a) => sameName(a.name, ref)))
      : undefined;
  if (found) return found;
  throw new AgentError(
    `No existe la materia «${String(ref ?? "")}». Las que hay: ${all.map((a) => a.name).join(", ") || "ninguna"}. Si es nueva, creala con crear_materia.`,
  );
}

function evaluation(data: AppData, id: unknown): AppTask {
  const t = data.tasks.find((x) => x.id === id);
  if (t?.kind !== "deliverable") throw new AgentError(`No existe la evaluación «${String(id)}».`);
  return t;
}

// ---- what there is ----

const instant = (tz: string, at: number) => {
  const p = localParts(tz, at);
  const hh = String(Math.floor(p.minuteOfDay / 60)).padStart(2, "0");
  return `${p.date} ${hh}:${String(p.minuteOfDay % 60).padStart(2, "0")}`;
};

const unitView = (u: Unit) => ({
  id: u.id,
  titulo: u.title,
  minutos: u.estimateMinutes,
  hecho: !!u.doneAt,
  ...(u.weight !== undefined && { peso: u.weight }),
  ...(u.skipped && { afuera: true }),
});

export function overview(data: AppData, now: number, days = 7) {
  const tz = data.settings.timezone;
  const past = pastSubjectIds(data, now);
  const subjects = subjectsOf(data);
  const nameOf = (id: string) => data.activities.find((a) => a.id === id)?.name ?? "";
  const byTask = new Map(progress(data, now).map((p) => [p.task.id, p]));
  const today = localParts(tz, now).date;
  const until = zonedInstant(tz, addDays(today, days), 0);
  const { result } = refreshPlan(data, now);
  const block = (b: AppData["plan"][number]) => ({
    bloque_id: b.id,
    tarea_id: b.taskId,
    tarea: data.tasks.find((t) => t.id === b.taskId)?.title ?? "",
    materia: nameOf(b.activityId),
    desde: instant(tz, b.start),
    hasta: instant(tz, b.end),
  });
  return {
    ahora: instant(tz, now),
    zona: tz,
    cuatrimestre: data.preferences?.semester ?? null,
    materias: subjects
      .filter((a) => !past.has(a.id))
      .map((a) => {
        const study = studyOf(data, a);
        const p = study && byTask.get(study.id);
        return {
          id: a.id,
          nombre: a.name,
          estudio_semanal: study
            ? { minutos: study.estimateMinutes || study.minMinutes, faltan: p?.remainingMinutes }
            : null,
        };
      }),
    materias_anteriores: subjects.filter((a) => past.has(a.id)).map((a) => a.name),
    evaluaciones: data.tasks
      .filter((t) => t.kind === "deliverable" && t.status === "active")
      .filter((t) => (t.deadline ?? now) > now - 7 * DAY * MINUTE)
      .sort((a, b) => (a.deadline ?? 0) - (b.deadline ?? 0))
      .map((t) => {
        const p = byTask.get(t.id);
        return {
          id: t.id,
          materia: nameOf(t.activityId),
          titulo: t.title,
          tipo: t.exam ? "parcial" : "entrega",
          fecha: t.deadline === undefined ? null : instant(tz, t.deadline),
          total_minutos: p ? shownTotal(p) : t.estimateMinutes,
          faltan_minutos: p?.remainingMinutes ?? null,
          minimo_minutos: t.minMinutes,
          ...(t.needsReview && { espera_ok: true }),
          temas: t.units.map(unitView),
        };
      }),
    rutinas: data.tasks
      .filter((t) => t.kind === "habit" && t.status === "active" && isRoutine(data, t))
      .map((t) => ({ nombre: t.title, veces: t.sessionsPerWeek, minutos: t.sessionMinutes })),
    sin_confirmar: pendingConfirmations(data, now).slice(-30).map(block),
    plan: data.plan.filter((b) => b.end > now && b.start < until).map(block),
    entra_todo: result.feasible,
    ultimo_cambio: data.planHistory?.at(-1)?.label ?? null,
  };
}

// ---- what can be changed ----

/** Runs the steps in order, each a millisecond after the last: two records never share a key. */
function run(data: AppData, now: number, steps: Step[]): AppData {
  return steps.reduce((d, s, i) => reducer(d, { ...s, now: now + i } as Action), data);
}

function newSubject(data: AppData, args: Args, now: number): AppData {
  const name = text(args, "nombre", NAME_MAX);
  if (data.activities.some((a) => sameName(a.name, name)))
    throw new AgentError(`Ya existe «${name}».`);
  return run(data, now, [{ type: "newSubject", name }]);
}

/** What the topic changes. A new one, or one looked up by its name, always says it. */
function unitPatch(t: Args): Partial<Unit> {
  return {
    ...((given(t.titulo) || !given(t.id)) && { title: text(t, "titulo", TITLE_MAX) }),
    ...(given(t.minutos) && {
      estimateMinutes: minutes(t.minutos, "minutos", UNIT_MINUTES_MIN, UNIT_MINUTES_MAX),
    }),
    ...(given(t.peso) && { weight: minutes(t.peso, "peso", 0, 100) }),
  };
}

/** The topics without the ones to take out: never one already done. */
function withoutUnits(units: Unit[], gone: string[]): Unit[] {
  for (const id of gone) {
    const u = units.find((x) => x.id === id);
    if (!u) throw new AgentError(`No existe el tema «${id}» en esta evaluación.`);
    if (u.doneAt) throw new AgentError(`«${u.title}» ya está hecho: no se quita.`);
  }
  return units.filter((u) => !gone.includes(u.id));
}

/** One topic more, or the known one (by id or name) with its changes. */
function withUnit(units: Unit[], t: Args): Unit[] {
  const patch = unitPatch(t);
  const was = units.find((u) =>
    given(t.id) ? u.id === t.id : sameName(u.title, patch.title ?? ""),
  );
  if (was) return units.map((u) => (u === was ? { ...u, ...patch } : u));
  if (given(t.id)) throw new AgentError(`No existe el tema «${String(t.id)}» en esta evaluación.`);
  const { title = "", estimateMinutes } = patch;
  if (estimateMinutes === undefined) throw new AgentError(`Faltan los minutos de «${title}».`);
  return [...units, { ...patch, id: newId(), title, estimateMinutes }];
}

/** The topics after the edit: the ones it does not name stay as they are. */
function mergeUnits(task: AppTask | undefined, args: Args): Unit[] {
  const units = list(args, "temas").reduce(
    withUnit,
    withoutUnits(task?.units ?? [], ids(args, "quitar_temas")),
  );
  if (units.length > UNITS_PER_TASK_MAX)
    throw new AgentError(`Son demasiados temas: máximo ${UNITS_PER_TASK_MAX}.`);
  return units;
}

function deadlineOf(data: AppData, args: Args, delivery: boolean, now: number): number {
  const date = text(args, "fecha", 10);
  const wrong = dateError(date, now);
  if (wrong) throw new AgentError(wrong);
  let minute = delivery ? 23 * 60 + 59 : 8 * 60;
  if (given(args.hora)) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(args.hora));
    if (!m) throw new AgentError("«hora» va como HH:MM.");
    minute = Number(m[1]) * 60 + Number(m[2]);
  }
  return zonedInstant(data.settings.timezone, date, minute);
}

const KINDS = ["parcial", "entrega", "presentacion"] as const;
type Kind = (typeof KINDS)[number];

function kindOf(args: Args): Kind | undefined {
  if (!given(args.tipo)) return undefined;
  const kind = KINDS.find((k) => k === args.tipo);
  if (!kind) throw new AgentError("«tipo» es parcial, entrega o presentacion.");
  return kind;
}

/** What a new evaluation of its kind takes when nobody says. */
function effortOf(kind: Kind) {
  if (kind === "parcial") return DEFAULTS.parcial;
  return kind === "entrega" ? DEFAULTS.entrega : DEFAULTS.presentacion;
}

/** The evaluation the edit starts from: the one with that id, or a blank one. */
function startingPoint(data: AppData, args: Args, now: number): AppTask {
  if (given(args.id)) {
    const task = evaluation(data, args.id);
    if (task.status === "active") return task;
    throw new AgentError(`«${task.title}» ya no está activa: se recupera desde la app.`);
  }
  const kind = kindOf(args);
  if (!kind) throw new AgentError("Falta «tipo».");
  const activityId = subject(data, args.materia).id;
  const title = text(args, "titulo", TITLE_MAX);
  const twin = data.tasks.find(
    (t) =>
      t.kind === "deliverable" &&
      t.status === "active" &&
      t.activityId === activityId &&
      sameName(t.title, title),
  );
  if (twin) throw new AgentError(`Ya existe «${twin.title}» (id ${twin.id}): editala con su id.`);
  const effort = effortOf(kind);
  return {
    id: newId(),
    kind: "deliverable",
    status: "active",
    priority: effort.priority,
    activityId,
    title,
    deadline: deadlineOf(data, args, kind === "entrega", now),
    estimateMinutes: effort.estimate,
    minMinutes: effort.min,
    units: [],
  };
}

/** Topics, total and minimum after the edit; the minimum keeps its share unless it is given. */
function workOf(from: AppTask, args: Args) {
  const units = mergeUnits(from, args);
  if (units.length > 0 && given(args.minutos))
    throw new AgentError("Con temas, el total es la suma de sus minutos: no mandes «minutos».");
  const sum = units.filter((u) => !u.skipped).reduce((n, u) => n + u.estimateMinutes, 0);
  let total = from.estimateMinutes;
  if (given(args.minutos)) total = minutes(args.minutos, "minutos", 1, ESTIMATE_MINUTES_MAX);
  else if (units.length > 0 && (given(args.temas) || given(args.quitar_temas))) total = sum;
  if (total > ESTIMATE_MINUTES_MAX)
    throw new AgentError(`Son más de ${ESTIMATE_MINUTES_MAX / 60} horas en total.`);
  const share = Math.min(1, from.minMinutes / Math.max(1, from.estimateMinutes));
  const least = given(args.minimo_minutos)
    ? minutes(args.minimo_minutos, "minimo_minutos", 0, total)
    : Math.round(total * share);
  return { units, estimateMinutes: total, minMinutes: least };
}

function saveEvaluation(data: AppData, args: Args, now: number): AppData {
  const from = startingPoint(data, args, now);
  const kind = kindOf(args);
  const exam = kind ? kind === "parcial" : !!from.exam;
  const delivery = kind ? kind === "entrega" : !exam;
  const task: AppTask = {
    ...from,
    ...workOf(from, args),
    ...(given(args.materia) && { activityId: subject(data, args.materia).id }),
    ...(given(args.titulo) && { title: text(args, "titulo", TITLE_MAX) }),
    ...(given(args.fecha) && { deadline: deadlineOf(data, args, delivery, now) }),
    // Saving a detected one accepts it, as «Ajustar» does in the Bandeja.
    needsReview: undefined,
    exam: exam || undefined,
  };
  return run(data, now, [{ type: "saveTask", task }]);
}

function weeklyStudy(data: AppData, args: Args, now: number): AppData {
  const a = subject(data, args.materia);
  const total = minutes(args.minutos_por_semana, "minutos_por_semana", 0, 7 * DAY);
  return run(data, now, [{ type: "weeklyStudy", activityId: a.id, minutes: total }]);
}

/** One topic part done: it splits, so what is done counts and what is left stays to plan. */
function splitUnit(task: AppTask, id: string, percent: number): { task: AppTask; done: string } {
  const u = task.units.find((x) => x.id === id) as Unit;
  const worked = Math.round((u.estimateMinutes * percent) / 100);
  if (worked < UNIT_MINUTES_MIN || u.estimateMinutes - worked < UNIT_MINUTES_MIN)
    return { task, done: id };
  const done: Unit = {
    id: newId(),
    title: `${u.title.slice(0, TITLE_MAX - 10)} (avance)`,
    estimateMinutes: worked,
  };
  const left: Unit = { ...u, estimateMinutes: u.estimateMinutes - worked };
  if (u.weight !== undefined) {
    done.weight = Math.round((u.weight * percent) / 100);
    left.weight = u.weight - done.weight;
  }
  const units = task.units.flatMap((x) => (x.id === id ? [done, left] : [x]));
  return { task: { ...task, units }, done: done.id };
}

/** Where the minutes of a study session go: a block of the plan, an evaluation or the weekly study. */
function target(data: AppData, s: Args): { taskId: string; block?: AppData["plan"][number] } {
  const named = ["bloque_id", "evaluacion_id", "materia"].filter((k) => given(arg(s, k)));
  if (named.length !== 1)
    throw new AgentError("Cada sesión lleva uno solo: «bloque_id», «evaluacion_id» o «materia».");
  if (given(s.bloque_id)) {
    const block = data.plan.find((b) => b.id === s.bloque_id);
    if (!block) throw new AgentError(`No existe el bloque «${String(s.bloque_id)}».`);
    return { taskId: block.taskId, block };
  }
  if (given(s.evaluacion_id)) return { taskId: evaluation(data, s.evaluacion_id).id };
  const a = subject(data, s.materia);
  const study = studyOf(data, a);
  if (!study)
    throw new AgentError(
      `${a.name} no tiene estudio semanal: usá estudio_semanal primero, o «evaluacion_id».`,
    );
  return { taskId: study.id };
}

/** The task a topic still to do belongs to. */
function ownerOf(data: AppData, id: string): AppTask {
  const task = data.tasks.find((t) => t.units.some((u) => u.id === id));
  const unit = task?.units.find((u) => u.id === id);
  if (!task || !unit) throw new AgentError(`No existe el tema «${id}».`);
  if (unit.doneAt) throw new AgentError(`«${unit.title}» ya estaba hecho.`);
  return task;
}

/** The topics a session closes, by their task, with the half-done ones already split. */
function topicsDone(data: AppData, s: Args, now: number) {
  const complete = ids(s, "temas_hechos");
  const closed = complete.map((id) => ({ owner: ownerOf(data, id).id, id }));
  let next = data;
  list(s, "temas_avance").forEach((p, i) => {
    const id = text(p, "id", 100);
    if (complete.includes(id))
      throw new AgentError("Un tema va como hecho o con avance, no los dos.");
    const owner = ownerOf(next, id);
    const cut = splitUnit(owner, id, minutes(p.porcentaje, "porcentaje", 1, 100));
    if (cut.task !== owner)
      next = reducer(next, { type: "saveTask", task: cut.task, now: now + i });
    closed.push({ owner: owner.id, id: cut.done });
  });
  return { next, closed };
}

/** The answer to a block of the plan, as the Bandeja would record it. */
function blockAnswer(block: AppData["plan"][number], spent: number, unitIds: string[]): Step {
  const whole = (block.end - block.start) / MINUTE;
  const partly = spent < whole ? "partial" : "done";
  const status = spent === 0 && unitIds.length === 0 ? "missed" : partly;
  return {
    type: "checkIn",
    checkIn: { blockId: block.id, taskId: block.taskId, status, minutesDone: spent, unitIds },
  };
}

function session(data: AppData, s: Args, now: number): AppData {
  const { taskId, block } = target(data, s);
  if (block && block.start > now)
    throw new AgentError("Ese bloque todavía no empezó: cargalo por «evaluacion_id» o «materia».");
  if (!block && !given(s.minutos)) throw new AgentError("Faltan los «minutos» de la sesión.");
  const spent =
    block && !given(s.minutos)
      ? (block.end - block.start) / MINUTE
      : minutes(s.minutos, "minutos", 0, DAY);
  const { next, closed } = topicsDone(data, s, now);
  const of = (owner: string) => closed.filter((c) => c.owner === owner).map((c) => c.id);
  // Weekly study usually closes topics of a parcial: those are marked there, with no minutes.
  const others = [...new Set(closed.map((c) => c.owner))].filter((owner) => owner !== taskId);
  return run(next, now + 500, [
    block
      ? blockAnswer(block, spent, of(taskId))
      : { type: "logProgress", taskId, minutes: spent, unitIds: of(taskId) },
    ...others.map((owner) => ({
      type: "logProgress" as const,
      taskId: owner,
      minutes: 0,
      unitIds: of(owner),
    })),
  ]);
}

function logStudy(data: AppData, args: Args, now: number): AppData {
  const sessions = list(args, "sesiones");
  if (sessions.length === 0) throw new AgentError("Falta «sesiones».");
  if (sessions.length > 50) throw new AgentError("Hasta 50 sesiones por vez.");
  // Room for the steps of each one, so no two records fall on the same millisecond.
  return sessions.reduce((d, s, i) => session(d, s, now + i * 1000), data);
}

function reopen(data: AppData, args: Args, now: number): AppData {
  const wanted = ids(args, "temas");
  if (wanted.length === 0) throw new AgentError("Falta «temas».");
  const steps: Step[] = [];
  for (const t of data.tasks) {
    const own = t.units.filter((u) => wanted.includes(u.id) && u.doneAt).map((u) => u.id);
    if (own.length)
      steps.push({ type: "logProgress", taskId: t.id, minutes: 0, reopenUnitIds: own });
  }
  if (steps.length === 0) throw new AgentError("Ninguno de esos temas está hecho.");
  return run(data, now, steps);
}

/** Only the change it was told about: never one the person made since on the screen. */
function undo(data: AppData, args: Args, now: number): AppData {
  const last = data.planHistory?.at(-1);
  if (!last) throw new AgentError("No hay nada para deshacer.");
  if (args.cambio !== last.label)
    throw new AgentError(`Lo último es «${last.label}»: mandá ese texto en «cambio» si es ese.`);
  return run(data, now, [{ type: "undoPlan", only: last }]);
}

// ---- the tools ----

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const listOf = (items: object, description: string) => ({ type: "array", items, description });
const object = (properties: object, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export interface Tool {
  description: string;
  inputSchema: object;
  /** Absent: it only reads. */
  change?: (data: AppData, args: Args, now: number) => AppData;
}

const tools: Record<string, Tool> = {
  resumen: {
    description:
      "Lo que hay en critiCal: materias con su estudio semanal, evaluaciones con sus temas (ids, minutos, hechos), rutinas, bloques sin confirmar y el plan de los próximos días. Llamala antes de cambiar algo.",
    inputSchema: object({ dias: num("Días de plan a mostrar, 1 a 14 (por defecto 7)") }),
  },
  crear_materia: {
    description: "Crea una materia que no existe.",
    inputSchema: object({ nombre: str("Nombre de la materia") }, ["nombre"]),
    change: newSubject,
  },
  guardar_evaluacion: {
    description:
      "Crea un parcial, entrega o presentación, o edita uno con su id. Los temas que mandás se agregan o actualizan (por id o por nombre); los que no mandás quedan como están. Al editar, mandá solo lo que cambia.",
    inputSchema: object({
      id: str("Solo para editar"),
      materia: str("Nombre o id; obligatoria al crear"),
      titulo: str("Ej.: Parcial 1; obligatorio al crear"),
      tipo: { type: "string", enum: KINDS, description: "Obligatorio al crear" },
      fecha: str("AAAA-MM-DD; obligatoria al crear"),
      hora: str("HH:MM; por defecto 08:00, o 23:59 si es entrega"),
      minutos: num("Total estimado, solo si no tiene temas"),
      minimo_minutos: num("Lo mínimo que hay que hacer sí o sí"),
      temas: listOf(
        object({
          id: str("Para editar uno que ya está"),
          titulo: str("Nombre del tema"),
          minutos: num("Estudio estimado del tema"),
          peso: num("Cuánto pesa en la evaluación, 0 a 100"),
        }),
        "En el orden en que se dictan",
      ),
      quitar_temas: listOf({ type: "string" }, "Ids de temas sin hacer que se sacan"),
    }),
    change: saveEvaluation,
  },
  estudio_semanal: {
    description:
      "Fija cuántos minutos por semana se estudia una materia, como una rutina. 0 lo apaga. critiCal elige los días y horas.",
    inputSchema: object({ materia: str("Nombre o id"), minutos_por_semana: num("0 a 10080") }, [
      "materia",
      "minutos_por_semana",
    ]),
    change: weeklyStudy,
  },
  registrar_estudio: {
    description:
      "Anota sesiones de estudio ya hechas. Si coincide con un bloque de «sin_confirmar» usá su bloque_id, así no cuenta dos veces. Con «materia» los minutos van al estudio semanal, y los temas igual quedan hechos en su parcial.",
    inputSchema: object(
      {
        sesiones: listOf(
          object({
            bloque_id: str("Un bloque del plan que ya empezó (0 minutos: no lo hizo)"),
            evaluacion_id: str("Estudio para esa evaluación"),
            materia: str("Estudio semanal de la materia (nombre o id)"),
            minutos: num("Minutos dedicados; con bloque_id, por defecto el bloque entero"),
            temas_hechos: listOf({ type: "string" }, "Ids de temas terminados"),
            temas_avance: listOf(
              object(
                { id: str("Id del tema"), porcentaje: num("Qué parte de lo que faltaba, 1 a 100") },
                ["id", "porcentaje"],
              ),
              "Temas a medias: el resto queda para estudiar",
            ),
          }),
          "Una por sesión, en orden; cada una con bloque_id, evaluacion_id o materia (uno solo)",
        ),
      },
      ["sesiones"],
    ),
    change: logStudy,
  },
  reabrir_temas: {
    description: "Vuelve a poner como no hechos temas marcados por error.",
    inputSchema: object({ temas: listOf({ type: "string" }, "Ids de temas") }, ["temas"]),
    change: reopen,
  },
  deshacer: {
    description: "Deshace el último cambio, el que resumen muestra en «ultimo_cambio».",
    inputSchema: object({ cambio: str("El texto exacto de «ultimo_cambio»") }, ["cambio"]),
    change: undo,
  },
};

export const TOOLS = new Map(Object.entries(tools));

export const INSTRUCTIONS = `critiCal organiza el estudio de la persona: ella (o vos) carga materias, evaluaciones con temas y minutos semanales, y critiCal decide solo los días y las horas. No armes horarios vos.

Organizar el semestre o sumar material nuevo:
1. Leé resumen y el material publicado de cada materia (por ejemplo con el MCP de Moodle).
2. Andá materia por materia. Proponé los temas en el orden en que se dictan, a qué evaluación van y cuánto lleva cada uno; preguntá cuánto tiempo quiere dedicarle por semana. No inventes fechas ni temas: si falta algo, preguntá.
3. Guardá recién con su OK. Si el material nuevo ya está cubierto por un tema cargado, no lo repitas.
Las estimaciones son un punto de partida: ajustalas cuando diga que algo le costó más o tiene menos tiempo.

Estudio de la semana: el tema a sugerir es el primero sin hacer entre los que ya se dictaron. Se estudia con el tiempo del estudio semanal, aunque el tema figure en el parcial.

Hacé los cambios de a uno, sin llamadas en paralelo; si una falla, mirá resumen antes de repetirla.

Cuando cuente qué estudió, separalo en sesiones, resolvé los ids con resumen y usá registrar_estudio una sola vez. Si no queda claro qué tema o cuántos minutos, preguntá antes de anotar.

Si entra_todo es falso, decilo: hay mínimos que no entran y eso se resuelve en la Bandeja de la app.`;

/** What a tool answers after a change: enough to tell the person what stood. */
export function afterChange(before: AppData, after: AppData, now: number) {
  const was = new Map(before.tasks.map((t) => [t.id, JSON.stringify(t)]));
  const view = overview(after, now, 7);
  const touched = new Set(
    after.tasks.filter((t) => was.get(t.id) !== JSON.stringify(t)).map((t) => t.id),
  );
  return {
    ok: true,
    materias: view.materias,
    evaluaciones: view.evaluaciones.filter((e) => touched.has(e.id)),
    sin_confirmar: view.sin_confirmar.length,
    entra_todo: view.entra_todo,
    ultimo_cambio: view.ultimo_cambio,
  };
}
