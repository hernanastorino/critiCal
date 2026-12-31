import { useEffect, useId, useState } from "react";
import { useSync } from "../Connected.js";
import { hhmmToMinutes, minutesToHhmm } from "../format.js";
import { NOTIFY_DEFAULTS, type NotificationPrefs } from "../model.js";
import { disablePush, enablePush, type PushState, pushState } from "../push.js";
import { useStore } from "../store.js";
import { Section } from "./Section.js";
import { Actions, TextField } from "./ui/field.js";

const STATE_TEXT: Record<Exclude<PushState, "on" | "off">, string> = {
  unsupported: "Este navegador no permite notificaciones.",
  "needs-install":
    "En el iPhone las notificaciones llegan solo a la app instalada: Compartir → Agregar a inicio, y abrila desde ahí.",
  denied: "Las notificaciones están bloqueadas. Activalas en Ajustes → Notificaciones → critiCal.",
};

/** The button that turns this device on or off, or why there is none. */
function deviceToggle(
  signedIn: boolean,
  state: PushState | null,
  busy: boolean,
  toggle: () => Promise<void>,
) {
  if (!signedIn)
    return <p className="meta">Entrá con Google para recibir avisos en este dispositivo.</p>;
  if (state && state !== "on" && state !== "off")
    return <p className="meta">{STATE_TEXT[state]}</p>;
  return (
    <Actions>
      <button
        type="button"
        className={`btn${state === "on" ? "" : " primary"}`}
        disabled={busy || state === null}
        onClick={() => void toggle()}
      >
        {state === "on" ? "Desactivar en este dispositivo" : "Activar en este dispositivo"}
      </button>
    </Actions>
  );
}

/** Push notifications: this device's subscription and which ones to send. */
export function Notifications() {
  const sync = useSync();
  const { data, dispatch } = useStore();
  const prefs = { ...NOTIFY_DEFAULTS, ...data.preferences?.notifications };
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const proposalsId = useId();
  const sundayId = useId();

  useEffect(() => {
    pushState()
      .then(setState)
      .catch(() => {
        setState("unsupported");
      });
  }, []);

  const save = (patch: NotificationPrefs) => {
    dispatch({
      type: "preferences",
      preferences: {
        ...data.preferences,
        notifications: { ...data.preferences?.notifications, ...patch },
      },
    });
  };

  const toggle = async () => {
    if (!sync) return;
    setBusy(true);
    setError(null);
    try {
      setState(state === "on" ? await disablePush(sync.client) : await enablePush(sync.client));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section>
      {deviceToggle(!!sync, state, busy, toggle)}
      {error && <p className="meta problem">{error}</p>}
      <div className="check flush">
        {/* The whole line is the label: its box is the 44 px touch target of the checkbox. */}
        <label className="check" htmlFor="notif-critical" style={{ flex: 1 }}>
          <input
            id="notif-critical"
            type="checkbox"
            checked={!!sync && prefs.critical}
            disabled={!sync}
            onChange={(e) => {
              save({ critical: e.target.checked });
            }}
          />
          <span style={{ flex: 1 }}>Antes de cada bloque crítico</span>
        </label>
        <select
          aria-label="Minutos antes"
          disabled={!sync}
          className="auto-width"
          value={prefs.leadMinutes}
          onChange={(e) => {
            save({ leadMinutes: Number(e.target.value) });
          }}
        >
          {[5, 10, 15, 30, 60].map((m) => (
            <option key={m} value={m}>
              {m} min antes
            </option>
          ))}
        </select>
      </div>
      <label className="check">
        <input
          type="checkbox"
          aria-labelledby={proposalsId}
          checked={!!sync && prefs.proposals}
          disabled={!sync}
          onChange={(e) => {
            save({ proposals: e.target.checked });
          }}
        />
        <span id={proposalsId} style={{ flex: 1 }}>
          Cuando un evento nuevo cambia el plan de hoy
        </span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          aria-labelledby={sundayId}
          checked={!!sync && prefs.sunday}
          disabled={!sync}
          onChange={(e) => {
            save({ sunday: e.target.checked });
          }}
        />
        <span id={sundayId} style={{ flex: 1 }}>
          Planificación semanal del domingo
        </span>
      </label>
      <TextField
        label="Hora del recordatorio"
        type="time"
        className="time-field"
        disabled={!sync || !prefs.sunday}
        value={minutesToHhmm(prefs.sundayAt)}
        onChange={(e) => {
          save({ sundayAt: hhmmToMinutes(e.target.value) });
        }}
      />
    </Section>
  );
}
