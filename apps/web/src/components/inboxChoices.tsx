import type { Activity, OptionKind, PlanOption } from "../engine.js";
import { clipName, dayAndTime } from "../format.js";
import {
  displacedText,
  type NoFitKind,
  noFit,
  optionLine,
  optionsTitle,
  optionTitle,
} from "../friendly.js";
import type { AppTask } from "../model.js";
import { endOfDay, onlyImpossibleLeft, weekEnding } from "../planning.js";
import { hoursTooShort } from "../routineHours.js";
import type { useStore } from "../store.js";
import { type RoyAnim, RoyLine } from "./Roy.js";
import type { useToast } from "./Toast.js";

type Store = ReturnType<typeof useStore>;
type Data = Store["data"];
type Toast = ReturnType<typeof useToast>;

const noFitKind = (t: AppTask, activities: Activity[], slot: number): NoFitKind => {
  if (t.kind !== "habit") return "dated";
  if (t.study) return "study";
  const activity = activities.find((a) => a.id === t.activityId);
  // A franja too short for one session is the cause, not the number of times.
  const session = t.sessionMinutes ?? activity?.minBlockMinutes ?? 0;
  if (activity?.kind === "rutina" && hoursTooShort(activity.validHours, session, slot))
    return "hours";
  // A habit made from Silos is not in Rutinas: it is edited where it was made.
  return activity?.kind === "rutina" ? "routine" : "habit";
};

/** Roy has this size in every «Elegí» card (SPEC §18.12). */
const ELEGI_ROY = 56;

/** Roy, small, in a pose of its own for each kind of option (SPEC §18.12). */
const OPTION_POSE: Record<OptionKind, RoyAnim> = {
  drop: "desarmado",
  "lower-minimum": "oruga",
  proportional: "cascada",
  "use-free-time": "puente",
  "minimum-only": "oruga",
  "move-event": "vayvuelve",
  "minimum-viable": "oruga",
  prioritize: "cascada",
  "start-earlier": "reposo",
};

/** What fits nowhere stays short whatever the option: say so, not «llegás». */
function stillShort(o: PlanOption, data: Data, impossible: Store["decisions"]["impossible"]) {
  if (!onlyImpossibleLeft(o, impossible)) return null;
  return data.tasks
    .filter((t) => impossible.includes(t.id) && o.result.status.some((s) => s.taskId === t.id))
    .map((t) => t.title);
}

export function optionsSection({
  decisions,
  noFits,
  data,
  plan,
  tz,
  now,
  choose,
}: {
  decisions: Store["decisions"];
  noFits: AppTask[];
  data: Data;
  plan: { feasible: boolean };
  tz: string;
  now: number;
  choose: (o: PlanOption) => void;
}) {
  return (
    <>
      {decisions.options.length > 0 && (
        <>
          <div className="section-title">{optionsTitle(plan.feasible)} · elegí</div>
          {noFits.map((t) => (
            <div key={t.id} className="card" style={{ ["--c" as string]: "var(--warn)" }}>
              <div className="title">«{t.title}» no entra</div>
              <RoyLine anim="hombros" size={ELEGI_ROY} uniform>
                {noFit(
                  t.title,
                  noFitKind(t, data.activities, data.settings.slotMinutes),
                  weekEnding(tz, now),
                )}
              </RoyLine>
            </div>
          ))}
          {decisions.options.map((o) => (
            <div
              key={o.id}
              className="card"
              style={{ ["--c" as string]: o.result.feasible ? "var(--ok)" : "var(--warn)" }}
            >
              <div className="title">{optionTitle(o)}</div>
              <RoyLine anim={OPTION_POSE[o.kind]} size={ELEGI_ROY} uniform>
                {optionLine(o, plan.feasible, stillShort(o, data, decisions.impossible))}
              </RoyLine>
              <button
                type="button"
                className="btn small"
                aria-label={`Elegir: ${optionTitle(o)}`}
                onClick={() => {
                  choose(o);
                }}
              >
                Elegir
              </button>
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function recommendationsSection({
  decisions,
  dispatch,
  toast,
  tz,
  now,
}: {
  decisions: Store["decisions"];
  dispatch: Store["dispatch"];
  toast: Toast;
  tz: string;
  now: number;
}) {
  return (
    <>
      {decisions.recommendations.map((r) => (
        <div
          key={r.id}
          className="card"
          data-focus-title
          style={{ ["--c" as string]: "var(--warn)" }}
        >
          <div className="title">Sugerencia</div>
          <p className="meta">{r.message}</p>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              dispatch({ type: "relaxContext", until: endOfDay(tz, now) });
              toast.show("Hoy se mezclan más materias.", {
                undo: () => {
                  dispatch({ type: "undoPlan" });
                },
              });
            }}
          >
            Hacelo por hoy
          </button>
        </div>
      ))}
    </>
  );
}

export function displacedSection({ decisions }: { decisions: Store["decisions"] }) {
  return (
    <>
      {decisions.displaced.length > 0 && (
        <div className="section-title">Una rutina nueva le saca tiempo</div>
      )}
      {decisions.displaced.map((d) => (
        <div key={d.taskId} className="card" style={{ ["--c" as string]: "var(--warn)" }}>
          <div className="title">{clipName(d.title)}</div>
          <p className="meta">{displacedText(d)}</p>
        </div>
      ))}
    </>
  );
}

export function appliedSection({
  applied,
  tz,
  dispatch,
  toast,
}: {
  applied: NonNullable<Data["applied"]>;
  tz: string;
  dispatch: Store["dispatch"];
  toast: Toast;
}) {
  return (
    <>
      {applied.length > 0 && <div className="section-title">Decisiones que tomaste</div>}
      {applied.map((d) => (
        <div key={d.id} className="card">
          <div className="title">{d.label}</div>
          <p className="meta">{dayAndTime(tz, d.at)}</p>
          <button
            type="button"
            className="btn small"
            aria-label={`Deshacer: ${d.label}`}
            onClick={() => {
              dispatch({ type: "undoDecision", id: d.id });
              toast.show(`Deshecho: ${clipName(d.label, 60)}`);
            }}
          >
            Deshacer
          </button>
        </div>
      ))}
    </>
  );
}
