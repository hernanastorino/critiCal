import { useCallback, useEffect, useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { geminiKey } from "../remote.js";
import { Loading } from "./Loading.js";
import { Section } from "./Section.js";
import { Actions, FieldRow, TextField } from "./ui/field.js";

const ERRORS: Record<string, string> = {
  invalid_key: "Gemini no aceptó esa clave. Revisá que esté completa.",
  gemini_busy: "Gemini no responde ahora. Tocá «Guardar» de nuevo en un rato.",
  unreachable: "Sin conexión. Reconectate y tocá «Guardar» de nuevo.",
};

/** Which key is in use, in words; nothing while it is unknown. */
function keyNote(own: boolean | null, fallback: boolean): string {
  if (own === null) return "";
  if (own) return "Usás tu propia clave de Gemini para leer programas.";
  return fallback
    ? "Usás la clave de critiCal. Con la tuya, la cuota gratis es solo tuya."
    : "No hay clave de Gemini: cargá la tuya para leer programas con IA.";
}

function retryButton(show: boolean, load: () => unknown) {
  return (
    show && (
      <button type="button" className="btn small" onClick={() => void load()}>
        Volver a probar
      </button>
    )
  );
}

/** Your own Gemini key for reading syllabi; without one, the app's is used. */
export function GeminiKey() {
  const sync = useSync();
  const client = sync?.client;
  const [own, setOwn] = useState<boolean | null>(null);
  const [fallback, setFallback] = useState(true);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the latest question's answer counts: an older one arriving late is ignored.
  const latest = useRef(0);
  /** Reads which key is in use; returns a cancel for effects. */
  const load = useCallback(() => {
    if (!client) return undefined;
    let cancelled = false;
    const asked = ++latest.current;
    void geminiKey(client, "key_status").then((r) => {
      if (cancelled || asked !== latest.current) return;
      // Unknown, not "the app's key": the user may well have one stored.
      if (!r.ok) {
        setOwn(null);
        setError("No se pudo ver qué clave usás.");
        return;
      }
      setError(null);
      setOwn(r.own);
      setFallback(r.fallback !== false);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  useEffect(() => load(), [load]);

  if (!client) return null;

  const run = async (action: "set_key" | "clear_key") => {
    setBusy(true);
    setError(null);
    const r = await geminiKey(client, action, action === "set_key" ? key : undefined);
    setBusy(false);
    if (!r.ok) {
      setError(ERRORS[r.error] ?? "No se pudo guardar la clave. Tocá «Guardar» de nuevo.");
      return;
    }
    // A status answer still on its way is older than this change: it must not count.
    latest.current++;
    setOwn(r.own);
    if (r.fallback !== undefined) setFallback(r.fallback);
    setKey("");
  };

  return (
    <Section>
      {own === null && !error && <Loading kind="generic" label="Cargando qué clave usás" inline />}
      <p className="meta">
        {keyNote(own, fallback)} Se consigue gratis en{" "}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          Google AI Studio
        </a>
        . Queda guardada cifrada en el servidor y no se vuelve a mostrar.
      </p>
      <FieldRow>
        <TextField
          label="Clave de Gemini"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={own ? "Cambiar por otra clave" : "Pegá tu clave"}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
          }}
        />
        <button
          type="button"
          className="btn small primary"
          disabled={busy || !key.trim()}
          onClick={() => void run("set_key")}
        >
          Guardar
        </button>
      </FieldRow>
      {own !== false && (
        <Actions>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void run("clear_key")}
          >
            Quitar mi clave
          </button>
        </Actions>
      )}
      {error && <p className="meta problem">{error}</p>}
      {retryButton(own === null && !!error, load)}
    </Section>
  );
}
