// Everything the account holds, section by section, for an assistant to read. Pure.
import { AgentError, type Args, ids, instant } from "./agent.js";
import { DAYS, dateOf, oneOf, rangeText, startText } from "./agentTime.js";
import { ROLE_LABEL, roleOf, visibleEvents } from "./calendars.js";
import { addDays, localParts, zonedInstant } from "./engine.js";
import { minutesToHhmm } from "./format.js";
import { holidaysBetween } from "./holidays.js";
import { inboxRows } from "./inbox.js";
import { type AppData, type AppTask, NOTIFY_DEFAULTS } from "./model.js";
import { home, newSpots, unlocated } from "./places.js";
import {
  decisions,
  isPinned,
  isRoutine,
  mealTimes,
  pinClashes,
  refreshPlan,
  routineDone,
  standingCheckIns,
} from "./planning.js";
import { describeHours } from "./routineHours.js";
import {
  newClassTitles,
  pendingSplits,
  studyOf,
  subjectsOf,
  unassignedTasks,
  unsortedActivities,
} from "./subjects.js";
import { pastSubjectIds } from "./subjectTerm.js";
import { formOf } from "./weekForm.js";

const clockOf = (tz: string) => (t: number) => instant(tz, t);
const namesOf = (data: AppData) => (id: string) =>
  data.activities.find((a) => a.id === id)?.name ?? "";

interface View {
  data: AppData;
  now: number;
  from: number;
  to: number;
  at: ReturnType<typeof clockOf>;
  nameOf: ReturnType<typeof namesOf>;
}

function routineState(t: AppTask, now: number): string {
  if (t.status !== "active") return "archivada";
  if (t.paused) return "pausada";
  return t.skipUntil !== undefined && t.skipUntil > now ? "salteada_esta_semana" : "activa";
}

/** The routines and weekly studies, with the id every change needs. */
export function routinesView(data: AppData, now: number, all = false) {
  return data.tasks
    .filter((t) => t.kind === "habit" && isRoutine(data, t) && (all || t.status === "active"))
    .map((t) => {
      const a = data.activities.find((x) => x.id === t.activityId);
      return {
        id: t.id,
        nombre: t.title,
        veces: t.sessionsPerWeek,
        minutos: t.sessionMinutes,
        estado: routineState(t, now),
        hechas_esta_semana: routineDone(data, t, now),
        horario: describeHours(a?.validHours) || "sin límite",
        color: a?.color,
      };
    });
}

function inboxView({ data, now, at }: View) {
  const events = visibleEvents(data);
  const r = refreshPlan(data, now);
  const asked = decisions(r.input, r.result, { data, now });
  return {
    tarjetas: inboxRows(data, now).map(({ title, detail }) => `${title} · ${detail}`),
    opciones: asked.options.map((o) => ({ id: o.id, opcion: o.label })),
    sugerencias: asked.recommendations.map((x) => x.message),
    no_entran_ni_solas: asked.impossible.map((id) => data.tasks.find((t) => t.id === id)?.title),
    cambios_propuestos: data.proposals.map((p) => ({ id: p.id, mensaje: p.message })),
    detectadas: data.tasks
      .filter((t) => t.needsReview && t.status === "active")
      .map((t) => ({ id: t.id, titulo: t.title })),
    sin_materia: unassignedTasks(data).map((t) => ({ id: t.id, titulo: t.title })),
    clases_nuevas: newClassTitles(data).map((c) => ({ id: c.key, titulo: c.title })),
    sin_ordenar: unsortedActivities(data).map((a) => ({ id: a.id, nombre: a.name })),
    rutinas_separadas: pendingSplits(data).map((s) => ({
      id: s.routine.id,
      rutina: s.routine.name,
      materia: s.from.name,
    })),
    eventos_sin_lugar: unlocated(data, events, now).map((u) => ({
      evento: u.event.id,
      titulo: u.event.title,
      texto: u.text,
    })),
    direcciones_nuevas: newSpots(data, events, now).map((s) => ({
      direccion: s.text,
      minutos: s.spot.minutes,
    })),
    fijados_que_chocan: pinClashes(data, now, r.input).map((c) => ({
      bloque: c.pin.id,
      evento: c.event.id,
      titulo: c.event.title,
    })),
    eventos_movidos: (data.movedEvents ?? []).map((m) => ({ evento: m.eventId, a: at(m.start) })),
    decisiones_tomadas: (data.applied ?? []).map((d) => ({
      id: d.id,
      decision: d.label,
      cuando: at(d.at),
    })),
  };
}

function calendarView({ data, now, from, to, at, nameOf }: View) {
  const within = (x: { start: number; end: number }) => x.end > from && x.start < to;
  return {
    eventos: visibleEvents(data)
      .filter(within)
      .sort((a, b) => a.start - b.start)
      .map((e) => ({
        id: e.id,
        titulo: e.title,
        desde: at(e.start),
        hasta: at(e.end),
        lugar: e.location,
        ocupa: e.busy,
        todo_el_dia: !!e.allDay,
        se_puede_mover: !!e.flexible,
        tentativo: !!e.tentative,
        calendario: data.calendars?.find((c) => c.id === e.calendarId)?.name,
      })),
    bloques: data.plan.filter(within).map((b) => ({
      id: b.id,
      tarea: data.tasks.find((t) => t.id === b.taskId)?.title,
      materia: nameOf(b.activityId),
      desde: at(b.start),
      hasta: at(b.end),
      fijado: isPinned(b),
    })),
    comidas: mealTimes(data, now, from, to).map((m) => ({
      fecha: m.date,
      comida: m.kind,
      desde: m.at ? at(m.at.start) : null,
      hasta: m.at ? at(m.at.end) : null,
    })),
    comidas_cambiadas: data.mealChoices ?? [],
    dias_ajustados: data.overrides
      .filter((o) => o.date >= localParts(data.settings.timezone, from).date)
      .map((o) => ({
        fecha: o.date,
        me_levanto: o.wake === undefined ? undefined : minutesToHhmm(o.wake),
        me_acuesto: o.bed === undefined ? undefined : minutesToHhmm(o.bed % 1440),
        como: o.asWeekday === undefined ? undefined : DAYS[o.asWeekday],
      })),
    feriados: holidaysBetween(
      localParts(data.settings.timezone, from).date,
      localParts(data.settings.timezone, to).date,
    ),
  };
}

function subjectsView({ data, now }: View) {
  const past = pastSubjectIds(data, now);
  return subjectsOf(data).map((a) => ({
    id: a.id,
    nombre: a.name,
    alias: a.aliases ?? [],
    anterior: past.has(a.id),
    color: a.color,
    sesion_maxima: a.maxSessionMinutes,
    bloque_minimo: a.minBlockMinutes,
    prefiero: a.preferred ? rangeText(a.preferred) : null,
    empezar: startText(a.startAfter),
    usa_tiempo_libre: !a.academic,
    estudio_semanal_id: studyOf(data, a)?.id ?? null,
  }));
}

function tasksView({ data, at, nameOf }: View) {
  return data.tasks
    .filter((t) => t.kind === "deliverable")
    .map((t) => ({
      id: t.id,
      titulo: t.title,
      materia: nameOf(t.activityId),
      estado: { active: "activa", done: "hecha", dropped: "archivada" }[t.status],
      tipo: t.exam ? "parcial" : "entrega",
      fecha: t.deadline === undefined ? null : at(t.deadline),
      minutos: t.estimateMinutes,
      minimo_minutos: t.minMinutes,
      prioridad: t.priority,
      empezar: startText(t.startAfter),
      dia_antes_solo_esta: !!t.dayBeforeOnly,
      del_calendario: !!t.sourceEventId,
      temas: t.units.map((u) => ({
        id: u.id,
        titulo: u.title,
        minutos: u.estimateMinutes,
        hecho: !!u.doneAt,
        peso: u.weight,
        afuera: !!u.skipped,
      })),
    }));
}

function placesView({ data }: View) {
  const name = (id: string) => data.places?.find((p) => p.id === id)?.name ?? id;
  const title = (id: string) => data.events.find((e) => e.id === id)?.title ?? id;
  return {
    casa: home(data)?.name ?? null,
    lugares: (data.places ?? []).map((p) => ({
      id: p.id,
      nombre: p.name,
      alias: p.aliases,
      direccion: p.address,
      ubicado: p.lat != null,
      es_casa: !!p.isHome,
      como_voy: p.travelMode === "bus" ? "omnibus" : "auto",
    })),
    minutos_en_auto: (data.travelTimes ?? []).map((t) => ({
      desde: name(t.from),
      hasta: name(t.to),
      minutos: t.minutes,
      a_mano: t.manual,
    })),
    direcciones: (data.spots ?? []).map((s) => ({
      direccion: s.text,
      minutos: s.minutes,
      a_mano: !!s.manual,
      no_encontrada: !!s.failed,
      minutos_sugeridos: s.suggested,
    })),
    sin_traslado: data.noTravel ?? [],
    minutos_por_evento: Object.entries(data.eventTravel ?? {}).map(([id, t]) => ({
      evento: id,
      titulo: title(id),
      minutos: t.minutes,
    })),
    como_voy_por_evento: Object.entries(data.tripModes ?? {}).map(([id, m]) => ({
      evento: id,
      titulo: title(id),
      como_voy: m === "bus" ? "omnibus" : "auto",
    })),
    minutos_en_omnibus: Object.entries(data.tripMinutes ?? {}).map(([id, t]) => ({
      evento: id,
      titulo: title(id),
      ida: t.minutes,
      vuelta: t.back ?? t.minutes,
    })),
  };
}

function settingsView({ data }: View) {
  const s = data.settings;
  const notify = { ...NOTIFY_DEFAULTS, ...data.preferences?.notifications };
  return {
    zona: s.timezone,
    semana: s.week.map((d, i) => {
      const f = formOf(d);
      return {
        dia: DAYS.at(i),
        me_levanto: f.wake,
        arreglarse_minutos: Number(f.morning),
        desayuno: `${f.breakfast} (${f.breakfastMin} min)`,
        almuerzo: `${f.lunch} (${f.lunchMin} min)`,
        merienda: `${f.snack} (${f.snackMin} min)`,
        cena: `${f.dinner} (${f.dinnerMin} min)`,
        nada_de_estudio_desde: f.freeFrom,
        me_acuesto: f.bed,
      };
    }),
    materias_por_dia: s.maxActivitiesPerDay,
    margen_minutos: s.travelMarginMinutes,
    avisar_margen_minutos: s.warnSlackMinutes,
    semana_planificada: s.weekPlannedFor ?? null,
    cuatrimestre: data.preferences?.semester ?? null,
    feriados_como_domingo: data.preferences?.holidaysOff !== false,
    horas_detectadas: data.preferences?.importDefaults ?? "las de critiCal",
    avisos: {
      antes_de_bloques_criticos: notify.critical,
      minutos_antes: notify.leadMinutes,
      choques: notify.proposals,
      planificar_el_domingo: notify.sunday,
      hora_del_domingo: minutesToHhmm(notify.sundayAt),
    },
    calendarios: (data.calendars ?? []).map((c) => ({
      id: c.id,
      nombre: c.name,
      origen: c.source,
      uso: roleOf(c),
      significa: ROLE_LABEL[roleOf(c)],
    })),
  };
}

function historyView({ data, from, to, at, nameOf }: View) {
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const blocks = new Map(data.plan.map((b) => [b.id, b]));
  return {
    registros: standingCheckIns(data)
      .map((c) => ({ c, when: blocks.get(c.blockId)?.start ?? c.createdAt }))
      .filter(({ when }) => when >= from && when < to)
      .sort((a, b) => a.when - b.when)
      .map(({ c, when }) => ({
        bloque_id: c.blockId,
        tarea: tasks.get(c.taskId)?.title,
        materia: nameOf(tasks.get(c.taskId)?.activityId ?? ""),
        cuando: at(when),
        resultado: c.status === "missed" ? "no hecho" : c.status === "done" ? "hecho" : "una parte",
        minutos: c.minutesDone,
      })),
    para_deshacer: (data.planHistory ?? []).map((v) => `${at(v.at)} · ${v.label}`).reverse(),
  };
}

const allRoutines = ({ data, now }: View) => routinesView(data, now, true);

const SECTIONS = {
  bandeja: inboxView,
  calendario: calendarView,
  evaluaciones: tasksView,
  materias: subjectsView,
  rutinas: allRoutines,
  lugares: placesView,
  ajustes: settingsView,
  historial: historyView,
};

export const SECTION_NAMES = Object.keys(SECTIONS) as (keyof typeof SECTIONS)[];
/** The longest stretch read at once. */
const MAX_DAYS = 92;

export function details(data: AppData, args: Args, now: number) {
  const tz = data.settings.timezone;
  const wanted = ids(args, "secciones").map((s) => oneOf(s, "secciones", SECTION_NAMES));
  if (wanted.length === 0) throw new AgentError(`«secciones»: ${SECTION_NAMES.join(", ")}.`);
  const today = localParts(tz, now).date;
  // What was done is behind; everything else is ahead.
  const back = wanted.includes("historial") ? -7 : 0;
  const from = args.desde === undefined ? addDays(today, back) : dateOf(args.desde, "desde", now);
  const to = args.hasta === undefined ? addDays(today, 7) : dateOf(args.hasta, "hasta", now);
  if (to < from) throw new AgentError("«hasta» no puede ser antes de «desde».");
  if (to > addDays(from, MAX_DAYS)) throw new AgentError(`Hasta ${String(MAX_DAYS)} días por vez.`);
  const view: View = {
    data,
    now,
    from: zonedInstant(tz, from, 0),
    to: zonedInstant(tz, addDays(to, 1), 0),
    at: clockOf(tz),
    nameOf: namesOf(data),
  };
  const asked = Object.entries(SECTIONS).filter(([name]) => wanted.some((w) => w === name));
  return {
    ahora: instant(tz, now),
    desde: from,
    hasta: to,
    ...Object.fromEntries(asked.map(([name, read]) => [name, read(view)])),
  };
}
