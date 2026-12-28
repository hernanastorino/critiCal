import { type ReactNode, useEffect, useRef, useState } from "react";
import { clipName, dayDate, dueDate, hours } from "../format.js";
import { routineWeekText, siloWeekText } from "../friendly.js";
import type { AppTask } from "../model.js";
import {
  focusWeekAt,
  isRunning,
  progress,
  semesterLabel,
  shownTotal,
  siloWeekFit,
  splitPastSilos,
  type TaskProgress,
} from "../planning.js";
import { useStore } from "../store.js";
import { weekLeft } from "../week-review.js";
import { CountUp } from "./CountUp.js";
import { HeaderSettings } from "./HeaderSettings.js";
import { TaskDetail } from "./TaskDetail.js";
import { editorDraft, TaskEditor } from "./TaskEditor.js";
import { useToast } from "./Toast.js";

let pastOpen = false;

/** Once next week is planned, a routine's silo counts that one. */
function dueText(data: Parameters<typeof focusWeekAt>[0], p: TaskProgress, now: number) {
  if (p.task.kind !== "habit") return dueDate(data.settings.timezone, p.deadline, now);
  return focusWeekAt(data, now) === now ? "esta semana" : "la semana próxima";
}

function siloLabel(p: TaskProgress, due: string, overdue: boolean) {
  const when = p.task.kind === "habit" ? due : `${overdue ? "venció el" : "entrega"} ${due}`;
  return `${p.task.title}: faltan ${hours(p.remainingMinutes)}, ${when}`;
}

function fillOf(p: TaskProgress) {
  // A closed delivery shows what is left (0h), not the hours it once had.
  const total = p.remainingMinutes <= 0 ? 0 : shownTotal(p);
  const ratio = total > 0 ? Math.min(1, p.remainingMinutes / total) : 0;
  return { total, ratio };
}

/** A weekly silo switched off, shown faded. */
function offSilo(
  t: AppTask,
  data: ReturnType<typeof useStore>["data"],
  now: number,
  onOpen: () => void,
) {
  const color = data.activities.find((a) => a.id === t.activityId)?.color ?? "#888";
  return (
    <button
      type="button"
      key={t.id}
      data-task={t.id}
      className="silo off"
      aria-label={`${t.title}: desactivado`}
      onClick={onOpen}
    >
      <div className="tank" style={{ ["--c" as string]: color }} />
      <span className="name">{t.title}</span>
      <span className="due">
        {t.paused ? "pausado" : `vuelve el ${dayDate(data.settings.timezone, t.skipUntil ?? now)}`}
      </span>
    </button>
  );
}

function pastSection(
  total: number,
  open: boolean,
  setOpen: (v: boolean) => void,
  groups: () => ReactNode,
) {
  return (
    <>
      <button
        type="button"
        className="btn past-toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? "Ocultar anteriores" : `Ver anteriores (${total})`}
      </button>
      {open && groups()}
    </>
  );
}

function SiloButton({
  p,
  color,
  level,
  due,
  fit,
  overdue,
  onOpen,
}: {
  p: TaskProgress;
  color: string;
  level: string;
  due: string;
  fit: ReturnType<typeof siloWeekFit>;
  overdue: boolean;
  onOpen: () => void;
}) {
  const { total, ratio } = fillOf(p);
  return (
    <button
      type="button"
      data-task={p.task.id}
      className="silo"
      aria-label={siloLabel(p, due, overdue)}
      onClick={onOpen}
    >
      <div className={`tank ${level}`} style={{ ["--c" as string]: color }}>
        <span className={`total${ratio > 0.85 ? " on-fill" : ""}`}>
          <CountUp value={total} />
        </span>
        <div className="fill" style={{ height: `${ratio * 100}%` }} />
        {p.remainingMinutes > 0 && (
          <span className="left">
            <CountUp value={p.remainingMinutes} />
          </span>
        )}
      </div>
      <span className="name">{p.task.title}</span>
      {/* The amount in large type beside the capsule: drawn only by Liquid Glass (glass.css). */}
      <span className="silo-left" aria-hidden="true">
        {hours(p.remainingMinutes)}
      </span>
      <span className={`due${overdue ? " overdue" : ""}`}>{overdue ? `Venció · ${due}` : due}</span>
      {fit && <span className="due fit">{siloWeekText(fit.placed, fit.of)}</span>}
    </button>
  );
}

export function Silos() {
  const store = useStore();
  const { data, now, routineShort, result: planned } = store;
  const tz = data.settings.timezone;
  // A reload brings back the editor that was open, with what was typed.
  const [editing, setEditing] = useState<AppTask | "new" | null>(() => {
    const d = editorDraft("silos");
    if (!d) return null;
    return d.taskId === null ? "new" : (data.tasks.find((t) => t.id === d.taskId) ?? null);
  });
  const [detail, setDetail] = useState<AppTask | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const toast = useToast();
  // Remembered while the app is open, so a trip to another tab does not close it.
  const [showPast, setShowPastState] = useState(pastOpen);
  const setShowPast = (open: boolean) => {
    pastOpen = open;
    setShowPastState(open);
  };
  // Routines (Gym, etc.) live in Ajustes → Rutinas: they are not silos to empty.
  const isRoutine = (t: AppTask) =>
    data.activities.find((a) => a.id === t.activityId)?.kind === "rutina";
  const levels = new Map(planned.status.map((s) => [s.taskId, s.level]));
  const { current: items, past } = splitPastSilos(
    progress(data, now, focusWeekAt(data, now))
      .filter((p) => !isRoutine(p.task))
      .sort((a, b) => a.deadline - b.deadline || b.task.priority - a.task.priority),
    tz,
    // The real week, not the planned one: planning next week does not make this week's
    // deliveries «anteriores» (they are still ahead or just due).
    now,
  );
  // A task just saved with an old date leaves the view: say where it went.
  const pastIds = past.map((p) => p.task.id).join(" ");
  const seenPast = useRef<string | null>(null);
  useEffect(() => {
    const before = seenPast.current;
    seenPast.current = pastIds;
    if (before === null || showPast) return;
    const was = new Set(before.split(" "));
    const moved = past.find((p) => !was.has(p.task.id));
    if (moved) toast.show(`${clipName(moved.task.title)} pasó a «Ver anteriores»`);
  }, [pastIds, past, showPast, toast]);
  const pastGroups = new Map<string, TaskProgress[]>();
  for (const p of past) {
    const label = semesterLabel(tz, p.deadline);
    pastGroups.set(label, [...(pastGroups.get(label) ?? []), p]);
  }

  const silo = (p: TaskProgress) => {
    const color = data.activities.find((a) => a.id === p.task.activityId)?.color ?? "#888";
    // Said only while the Bandeja still asks about the plan: the same plan, the same verdict.
    const raw = siloWeekFit(data, now, p, planned);
    const asks = !!raw && store.planAsks;
    return (
      <SiloButton
        key={p.task.id}
        p={p}
        color={color}
        level={levels.get(p.task.id) ?? "ok"}
        due={dueText(data, p, now)}
        fit={asks ? raw : undefined}
        overdue={p.task.kind !== "habit" && p.deadline <= now && p.remainingMinutes > 0}
        onOpen={() => {
          setDetail(p.task);
        }}
      />
    );
  };
  // Weekly silos switched off (this week or until resumed), shown faded.
  const off = data.tasks.filter(
    (t) => t.status === "active" && !t.needsReview && !isRunning(t, now) && !isRoutine(t),
  );
  const week = weekLeft(data, now);
  // A routine that does not fit the week says so as the Bandeja's card does (same count).
  const short = new Map(routineShort.map((r) => [r.taskId, routineWeekText(r)]));

  return (
    <div className="screen">
      <div className="header">
        <h1 ref={titleRef} tabIndex={-1}>
          Lo que falta
        </h1>
        <HeaderSettings />
      </div>
      <div className="scroll">
        {items.length === 0 && off.length === 0 && (
          // An empty screen says what goes here and where to start (SPEC §14).
          <p className="empty">
            Acá van tus entregas y parciales: cada silo muestra cuánto te falta. Creá la primera con
            «Nueva».
          </p>
        )}
        <div className="silos">
          {items.map(silo)}
          {off.map((t) =>
            offSilo(t, data, now, () => {
              setDetail(t);
            }),
          )}
          <button
            type="button"
            className="silo"
            onClick={() => {
              setEditing("new");
            }}
            aria-label="Nueva actividad"
          >
            <div className="add-tank">+</div>
            <span className="name">Nueva</span>
          </button>
        </div>
        {past.length > 0 &&
          pastSection(past.length, showPast, setShowPast, () =>
            [...pastGroups].map(([label, group]) => (
              <section key={label} className="past-silos" aria-label={label}>
                <h2>{label}</h2>
                <div className="silos">{group.map(silo)}</div>
              </section>
            )),
          )}
        {week.length > 0 && (
          <div className="card">
            <div className="title">Esta semana: falta / asignado</div>
            <div className="pvd">
              {week.map((r) => (
                <div key={r.taskId} style={{ display: "contents" }}>
                  <span>
                    {r.title}
                    {r.routine && <span className="meta"> · rutina</span>}
                  </span>
                  <span className="meta flush">
                    <CountUp value={r.left} /> / <CountUp value={r.assigned} />
                  </span>
                  {r.routine && short.get(r.taskId) && (
                    <span className="meta fit flush" style={{ gridColumn: "1 / -1" }}>
                      {short.get(r.taskId)}
                    </span>
                  )}
                  <div className="track" style={{ ["--c" as string]: r.color }}>
                    <div
                      style={{
                        width: `${Math.min(100, (r.left / r.assigned) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      {detail && (
        <TaskDetail
          task={detail}
          onClose={() => {
            setDetail(null);
          }}
          onGone={() => titleRef.current?.focus()}
          onEdit={() => {
            setEditing(detail);
            setDetail(null);
          }}
        />
      )}
      {editing && (
        <TaskEditor
          origin="silos"
          task={editing === "new" ? undefined : editing}
          onClose={() => {
            const id = editing === "new" ? undefined : editing.id;
            setEditing(null);
            // A new date may move it to (or out of) «anteriores»: focus follows it, or
            // goes to the title when it is now hidden.
            requestAnimationFrame(() => {
              if (document.activeElement && document.activeElement !== document.body) return;
              const moved =
                id && document.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`);
              (moved || titleRef.current)?.focus();
            });
          }}
        />
      )}
    </div>
  );
}
