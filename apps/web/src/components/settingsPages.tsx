import type { ReactNode } from "react";
import type { useSync } from "../Connected.js";
import { localParts } from "../engine.js";
import { minutesToHhmm } from "../format.js";
import { archivedTasks, mealsOf } from "../planning.js";
import type { useStore } from "../store.js";
import { pastSubjectIds } from "../subjectTerm.js";
import { AgentSetup } from "./AgentSetup.js";
import { Appearance } from "./Appearance.js";
import { Archived } from "./Archived.js";
import { Backup } from "./Backup.js";
import { Calendars, healthy } from "./Calendars.js";
import { GeminiKey } from "./GeminiKey.js";
import { Invites } from "./Invites.js";
import { SettingsIcons as I } from "./icons.js";
import { Notifications } from "./Notifications.js";
import { Places } from "./Places.js";
import {
  ActivitySettings,
  DetectedDefaults,
  Routines,
  RuleSettings,
  WeekSettings,
} from "./Preferences.js";
import { Semester } from "./Semester.js";
import { SyllabusImport } from "./SyllabusImport.js";
import { About } from "./settingsRows.js";
import { WidgetSetup } from "./WidgetSetup.js";

export type PageId =
  | "semester"
  | "syllabus"
  | "week"
  | "subjects"
  | "routines"
  | "archived"
  | "rules"
  | "detected"
  | "places"
  | "calendars"
  | "notifications"
  | "widget"
  | "agent"
  | "ai"
  | "invites"
  | "backup"
  | "appearance"
  | "about"
  | "demo"
  | "account";

export interface Page {
  id: PageId;
  title: string;
  icon: () => ReactNode;
  /** What it is set to, shown at the right of its row. */
  value?: string;
  danger?: boolean;
  content: ReactNode;
}

/**
 * What each screen holds, in the words it is written with, so a search for a field finds its
 * screen («almuerzo» → Mi semana). Compared without accents or case. Add the words of a
 * new field here.
 */
export const KEYWORDS: Record<PageId, string> = {
  semester: "cuatrimestre semestre fechas empieza termina feriados domingo clases parcial examen",
  syllabus: "programa pdf ia gemini temas unidades evaluaciones horas de preparacion",
  week: "semana dias levanto me acuesto dormir desayuno almuerzo cena comida arreglarse estudio horario",
  subjects: "materias color alias sesion bloque minimo estudio semanal horas",
  routines: "rutinas gimnasio habito veces por semana minutos",
  archived: "archivadas archivar recuperar restaurar silos entregas actividades",
  rules: "reglas maximo materias por dia margen evento aviso",
  detected: "tiempo horas evaluacion detectado parcial entrega presentacion defensa examen minimo",
  places:
    "lugares casa facultad trabajo direccion alias traslados tiempos minutos auto omnibus bus rutas habituales",
  calendars:
    "calendarios google icloud apple sincronizar reconectar id contrasena especifica de app ocupado",
  notifications: "notificaciones avisos recordatorio push hora planificacion semanal domingo",
  agent: "claude ia asistente mcp código token conectar temas estudio",
  widget: "widget scriptable silos pantalla de inicio script",
  ai: "ia gemini clave google ai studio",
  invites: "invitaciones invitar email amigos acceso",
  backup: "respaldo descargar cargar exportar importar json copia",
  appearance: "apariencia liquid glass vidrio clasica legacy diseno estilo tema interfaz ui",
  about:
    "acerca de politica de privacidad datos legal atribucion fuente datos abiertos stm mtop intendencia montevideo teoricos horarios omnibus",
  demo: "demo de pruebas datos armados casos reiniciar ejemplo",
  account: "cuenta borrar eliminar revocar datos plan calendario",
};

/** The rows of Ajustes that are not screens, by the same kind of words. */
export const EXTRA_WORDS = {
  weekly: "planificacion semanal plan armar la semana",
  steps: "primeros pasos guia tutorial empezar",
  reset: "reiniciar demo borrar datos de ejemplo",
  out: "salir cerrar sesion",
};

type Data = ReturnType<typeof useStore>["data"];

/** Only the routines that show in «Rutinas» (with their silo); one left without it is not counted. */
const routineCount = (data: Data) =>
  data.activities.filter(
    (a) =>
      a.kind === "rutina" &&
      data.tasks.some((t) => t.activityId === a.id && t.kind === "habit" && t.status === "active"),
  ).length;

/** «Anteriores» are not counted: the row says how many the list shows. */
function subjectCount(data: Data, now: number) {
  const past = pastSubjectIds(data, now);
  return data.activities.filter((a) => a.kind !== "rutina" && !past.has(a.id)).length;
}

type Status = NonNullable<ReturnType<typeof useSync>>["status"];

function calendarState(name: string, c: Status["google"] | Status["icloud"]) {
  if (c?.connected) return `${name} ✓`;
  return c && !healthy(c) ? `${name}: revisar` : "";
}

const calendarsValue = (sync: ReturnType<typeof useSync>) =>
  sync
    ? [calendarState("Google", sync.status.google), calendarState("iCloud", sync.status.icloud)]
        .filter(Boolean)
        .join(" · ")
    : undefined;

// Every field «Mi semana» edits, not only wake and bed: meals and the rest count too.
// Normalized: a day without `morningMinutes` is the same as one with 0, and meals as the planner reads them.
// Field by field, in a fixed order (key order in the data must not matter).
const routineKey = (d: Data["settings"]["week"][number]) =>
  JSON.stringify([
    d.wake,
    d.morningMinutes ?? 0,
    d.bed,
    d.freeFrom,
    [...mealsOf(d)]
      .sort((a, b) => a.start - b.start || (a.kind ?? "").localeCompare(b.kind ?? ""))
      .map((m) => [m.kind ?? "", m.start, m.end]),
  ]);

/** One schedule when the days agree; else it says they differ, not today's alone. */
function weekValue(data: Data, now: number) {
  const { week, timezone } = data.settings;
  const same = week.every((d) => routineKey(d) === routineKey(week[0] as typeof d));
  if (!same) return "Varía";
  const weekDay = week[localParts(timezone, now).weekday];
  return weekDay ? `${minutesToHhmm(weekDay.wake)} – ${minutesToHhmm(weekDay.bed)}` : "";
}

export interface Group {
  label: string;
  pages: (Page | false)[];
}

/** The screens of Ajustes, in the order of the list. */
export function settingsGroups(x: {
  data: Data;
  now: number;
  sync: ReturnType<typeof useSync>;
  owner: boolean;
  ui: string;
  testDemo: boolean;
  open: (id: PageId) => void;
  initialActivity?: string;
}): Group[] {
  const { data, now, sync, owner, ui, testDemo, open, initialActivity } = x;
  const signedIn = !!sync;
  return [
    {
      label: "Planificar",
      pages: [
        { id: "semester", title: "Inicio de cuatrimestre", icon: I.flag, content: <Semester /> },
        signedIn && {
          id: "syllabus",
          title: "Cargar programa con IA",
          icon: I.doc,
          content: <SyllabusImport />,
        },
      ],
    },
    {
      label: "Mi tiempo",
      pages: [
        {
          id: "week",
          title: "Mi semana",
          icon: I.clock,
          // One schedule when the days agree; else it says they differ, not today's alone.
          value: weekValue(data, now),
          content: <WeekSettings />,
        },
        {
          id: "subjects",
          title: "Materias",
          icon: I.book,
          value: String(subjectCount(data, now)),
          content: (
            <ActivitySettings
              onOpen={(id) => {
                open(id);
              }}
              openId={initialActivity}
            />
          ),
        },
        {
          id: "routines",
          title: "Rutinas",
          icon: I.repeat,
          value: String(routineCount(data)),
          content: <Routines openId={initialActivity} />,
        },
        {
          id: "archived",
          title: "Archivadas",
          icon: I.box,
          value: String(archivedTasks(data).length),
          content: <Archived />,
        },
        { id: "rules", title: "Reglas", icon: I.rules, content: <RuleSettings /> },
        {
          id: "detected",
          title: "Tiempo por evaluación",
          icon: I.radar,
          content: <DetectedDefaults />,
        },
      ],
    },
    {
      label: "Lugares",
      pages: [
        {
          id: "places",
          title: "Lugares y traslados",
          icon: I.pin,
          value: String(data.places?.length ?? 0),
          content: <Places />,
        },
      ],
    },
    {
      label: "Conexiones",
      pages: [
        signedIn && {
          id: "calendars",
          title: "Calendarios",
          icon: I.link,
          value: calendarsValue(sync),
          content: <Calendars />,
        },
        {
          id: "notifications",
          title: "Notificaciones",
          icon: I.bell,
          content: <Notifications />,
        },
        signedIn && {
          id: "widget",
          title: "Widget de silos",
          icon: I.grid,
          content: <WidgetSetup />,
        },
        signedIn && { id: "agent", title: "Claude", icon: I.book, content: <AgentSetup /> },
        signedIn && { id: "ai", title: "Tu IA (Gemini)", icon: I.spark, content: <GeminiKey /> },
      ],
    },
    {
      label: "Apariencia",
      pages: [
        {
          id: "appearance",
          title: "Apariencia",
          icon: I.look,
          value: ui === "glass" ? "Liquid Glass" : "Clásica",
          content: <Appearance />,
        },
      ],
    },
    {
      label: "Cuenta",
      pages: [
        owner && { id: "invites", title: "Invitaciones", icon: I.users, content: <Invites /> },
        { id: "backup", title: "Respaldo", icon: I.box, content: <Backup /> },
        { id: "about", title: "Acerca de", icon: I.shield, content: <About /> },
        testDemo && {
          id: "demo",
          title: "Demo de pruebas",
          icon: I.doc,
          content: (
            <p className="meta">
              Datos armados para probar cada caso, solo en este dispositivo. «Reiniciar demo» los
              vuelve a cargar.
            </p>
          ),
        },
      ],
    },
  ];
}
