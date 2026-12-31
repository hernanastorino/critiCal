import { useState } from "react";
import { useSync } from "../Connected.js";
import { zonedInstant } from "../engine.js";
import { clipName } from "../format.js";
import {
  dateYearInRange,
  deadlineInRange,
  ESTIMATE_MINUTES_MAX,
  MAX_HOURS,
  NAME_MAX,
  TITLE_MAX,
} from "../limits.js";
import { newId, nextColor } from "../model.js";
import { readSyllabus } from "../remote.js";
import { useStore } from "../store.js";
import { editedHours, type PlannedAssessment, type Syllabus, syllabusTasks } from "../syllabus.js";
import { Loading } from "./Loading.js";
import { RoyLine } from "./Roy.js";
import { Section } from "./Section.js";
import { Actions, QuantityInput, TextField } from "./ui/field.js";

const MAX_BYTES = 3_000_000;

const ERRORS: Record<string, string> = {
  server_not_configured: "Falta la clave de Gemini en el servidor: cargá la tuya en Ajustes.",
  too_large: "El PDF es muy grande (máximo 3 MB).",
  invalid_pdf: "Ese archivo no parece un PDF. Probá con otro.",
  gemini_busy:
    "Gemini está saturado o sin cuota gratis por hoy. Tocá «Reintentar» en un rato, o cargá tu propia clave en Ajustes.",
  model_unavailable:
    "El modelo configurado en GEMINI_MODEL no existe: hay que corregirlo en Vercel. Mientras, cargá las evaluaciones a mano.",
  unreadable: "No pude entender el programa. Probá con otro PDF, o cargá las evaluaciones a mano.",
};

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      resolve(String(r.result).split(",")[1] ?? "");
    };
    r.onerror = () => {
      reject(r.error ?? new Error("No se pudo leer el archivo."));
    };
    r.readAsDataURL(file);
  });
}

/** A date the plan can use: present and in a sane range (not year 9999). */
function usableDate(date: string, now: number, tz: string) {
  // By the date as written: 1/1 of the year after the limit is out, in any zone.
  if (!dateYearInRange(date, now)) return false;
  try {
    return deadlineInRange(zonedInstant(tz, date, 12 * 60), now);
  } catch {
    // Beyond what a JavaScript date can hold (year 275760): not a date the plan can use.
    return false;
  }
}

interface Draft {
  subject: string;
  units: { title: string; hours: number; keep: boolean }[];
  assessments: (Syllabus["assessments"][number] & { key: string; keep: boolean; date: string })[];
}

const draftOf = (s: Syllabus): Draft => ({
  subject: s.subject,
  units: s.units.map((u) => ({ ...u, keep: true })),
  assessments: s.assessments.map((a, i) => ({
    ...a,
    key: `a${i}`,
    date: a.date ?? "",
    keep: true,
  })),
});

/** Hours field that keeps what is typed ("1,") until it loses focus, then bounds it. */
function HoursInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (hours: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <QuantityInput
      name={label}
      unit="h"
      inputMode="text"
      value={text ?? String(value)}
      onChange={(e) => {
        setText(e.target.value);
      }}
      onBlur={() => {
        if (text !== null) onChange(editedHours(text));
        setText(null);
      }}
    />
  );
}

/** Cargar un programa en PDF: Gemini propone unidades y evaluaciones; nada se crea sin OK. */
export function SyllabusImport() {
  const sync = useSync();
  const { data, now, dispatch } = useStore();
  const usable = (date: string) => usableDate(date, now, data.settings.timezone);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // The file that just failed for a reason that trying again can fix.
  const [retryFile, setRetryFile] = useState<File | null>(null);
  if (!sync) return null;

  const read = async (file: File) => {
    setError(null);
    setDone(null);
    setRetryFile(null);
    if (file.size > MAX_BYTES) {
      setError(ERRORS.too_large ?? null);
      return;
    }
    setBusy(true);
    let r: Awaited<ReturnType<typeof readSyllabus>>;
    try {
      r = await readSyllabus(sync.client, await toBase64(file));
    } catch {
      setError("No pude abrir ese archivo. Elegí el PDF de nuevo.");
      return;
    } finally {
      setBusy(false);
    }
    if (!r.ok) {
      if (r.error === "gemini_busy" || !ERRORS[r.error]) setRetryFile(file);
      setError(ERRORS[r.error] ?? "No pude leer el programa. Tocá «Reintentar».");
      return;
    }
    setDraft(draftOf(r.syllabus));
  };

  const confirm = (d: Draft) => {
    const hours = new Map(d.units.filter((u) => u.keep).map((u) => [u.title, u.hours]));
    const assessments: PlannedAssessment[] = d.assessments
      .filter((a) => a.keep && usable(a.date))
      .map((a) => ({
        title: a.title.trim().slice(0, TITLE_MAX) || "Evaluación",
        kind: a.kind,
        date: a.date,
        units: a.units
          .filter((t) => hours.has(t))
          .map((t) => ({
            title: t.slice(0, TITLE_MAX),
            minutes: (hours.get(t) ?? 0) * 60,
            weight: a.weights?.[t],
          })),
        minutes: a.hours * 60,
      }));
    const { activity, isNew, tasks } = syllabusTasks({
      subject: d.subject.trim().slice(0, NAME_MAX).trim() || "Materia",
      activities: data.activities,
      assessments,
      timeZone: data.settings.timezone,
      newId,
      color: nextColor(data.activities),
    });
    // One tap, one entry in the ↶: the materia and all its evaluaciones come out together.
    dispatch({
      type: "batch",
      label: `importar ${clipName(activity.name, 24)}`,
      actions:
        isNew && tasks.length === 0
          ? [{ type: "saveActivity", activity }]
          : tasks.map((task, i) => ({
              type: "saveTask",
              task,
              activity: isNew && i === 0 ? activity : undefined,
            })),
    });
    setDraft(null);
    setDone(`${activity.name}: ${tasks.length} evaluaciones agregadas ✓`);
  };

  return (
    <Section>
      <p className="meta">
        Gemini lee el programa y propone unidades, horas y evaluaciones; revisás todo antes de crear
        nada. Google puede usar el PDF para mejorar sus modelos: no subas datos personales.
      </p>
      {!draft && (
        <Actions>
          <label className="btn">
            {busy ? "Leyendo…" : "Elegir PDF"}
            <input
              type="file"
              accept="application/pdf"
              hidden
              aria-label="Programa en PDF"
              disabled={busy}
              onChange={(e) => {
                const f = Array.from(e.target.files ?? []).at(0);
                e.target.value = "";
                if (f) void read(f);
              }}
            />
          </label>
        </Actions>
      )}
      {busy && <Loading kind="ai" label="Leyendo el programa (puede tardar un rato)" />}
      {error && errorNote(error, busy ? null : retryFile, (file) => void read(file))}
      {done && <p className="meta">{done}</p>}
      {draft && draftReview({ draft, setDraft, usable, confirm })}
    </Section>
  );
}

function errorNote(error: string, retryFile: File | null, retry: (file: File) => void) {
  return (
    <>
      <div role="alert" className="problem">
        <RoyLine anim="desarmado">{error}</RoyLine>
      </div>
      {retryFile && (
        <button
          type="button"
          className="btn small"
          onClick={() => {
            retry(retryFile);
          }}
        >
          Reintentar
        </button>
      )}
    </>
  );
}

interface Review {
  draft: Draft;
  setDraft: (d: Draft | null) => void;
  /** A date the plan can use. */
  usable: (date: string) => boolean;
}

type Assessment = Draft["assessments"][number];

const setUnit = (
  { draft, setDraft }: Review,
  i: number,
  patch: Partial<Draft["units"][number]>,
) => {
  setDraft({ ...draft, units: draft.units.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
};

const setAssessment = ({ draft, setDraft }: Review, i: number, patch: Partial<Assessment>) => {
  setDraft({
    ...draft,
    assessments: draft.assessments.map((x, j) => (j === i ? { ...x, ...patch } : x)),
  });
};

/** Units of an assessment that are still kept: without any, its own hours count. */
const covered = (draft: Draft, a: Assessment) =>
  a.units.filter((t) => draft.units.some((u) => u.title === t && u.keep));

/** What the evaluation would take: the kept units it covers, or its own hours. */
function prepMinutes(draft: Draft, a: Assessment) {
  const kept = covered(draft, a);
  if (!kept.length) return a.hours * 60;
  return kept.reduce(
    (sum, t) => sum + (draft.units.find((u) => u.title === t)?.hours ?? 0) * 60,
    0,
  );
}

/** Under an evaluation: what it covers and what is wrong with it. */
function assessmentNote({ draft, usable }: Review, a: Assessment) {
  const kept = covered(draft, a);
  const dated = a.keep && !!a.date;
  return (
    <p className="meta">
      {kept.length ? `Abarca: ${kept.join(", ")}` : "Sin unidades: "}
      {a.keep && !a.date ? " · falta la fecha" : ""}
      {dated && !usable(a.date) ? " · revisá la fecha" : ""}
      {a.keep && prepMinutes(draft, a) > ESTIMATE_MINUTES_MAX
        ? ` · son más de ${MAX_HOURS} h: se limita a ${MAX_HOURS} h`
        : ""}
    </p>
  );
}

function unitRow(v: Review, u: Draft["units"][number], i: number) {
  return (
    <label key={u.title} className="check">
      <input
        type="checkbox"
        checked={u.keep}
        onChange={(e) => {
          setUnit(v, i, { keep: e.target.checked });
        }}
      />
      <span className="grow">{u.title}</span>
      {u.keep && u.hours === 0 && <span className="meta">0 h: no se crea</span>}
      <HoursInput
        label={`Horas de ${u.title}`}
        value={u.hours}
        onChange={(hours) => {
          setUnit(v, i, { hours });
        }}
      />
    </label>
  );
}

function assessmentCard(v: Review, a: Assessment, i: number) {
  return (
    <div key={a.key} className="card">
      <label className="check">
        <input
          type="checkbox"
          checked={a.keep}
          onChange={(e) => {
            setAssessment(v, i, { keep: e.target.checked });
          }}
        />
        <input
          className="grow"
          aria-label={`Nombre de ${a.key}`}
          maxLength={TITLE_MAX}
          value={a.title}
          onChange={(e) => {
            setAssessment(v, i, { title: e.target.value });
          }}
        />
        <input
          type="date"
          aria-label={`Fecha de ${a.title}`}
          value={a.date}
          onChange={(e) => {
            setAssessment(v, i, { date: e.target.value });
          }}
        />
      </label>
      {assessmentNote(v, a)}
      {covered(v.draft, a).length === 0 && (
        <div className="check">
          <span className="grow">Preparación</span>
          <HoursInput
            label={`Horas de preparación de ${a.key}`}
            value={a.hours}
            onChange={(hours) => {
              setAssessment(v, i, { hours });
            }}
          />
        </div>
      )}
    </div>
  );
}

/** What Gemini proposed, to go over before anything is created. */
function draftReview(v: Review & { confirm: (d: Draft) => void }) {
  const { draft, setDraft, usable, confirm } = v;
  return (
    <>
      <TextField
        label="Materia"
        name="Nombre de la materia"
        value={draft.subject}
        maxLength={NAME_MAX}
        onChange={(e) => {
          setDraft({ ...draft, subject: e.target.value });
        }}
      />
      <div className="title">Unidades</div>
      {draft.units.map((u, i) => unitRow(v, u, i))}
      <div className="title">Evaluaciones</div>
      {draft.assessments.map((a, i) => assessmentCard(v, a, i))}
      <Actions>
        <button
          type="button"
          className="btn primary"
          disabled={!draft.assessments.some((a) => a.keep && usable(a.date))}
          onClick={() => {
            confirm(draft);
          }}
        >
          Crear
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setDraft(null);
          }}
        >
          Descartar
        </button>
      </Actions>
    </>
  );
}
