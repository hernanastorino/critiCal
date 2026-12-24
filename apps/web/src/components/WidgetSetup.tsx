import { useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { personalToken } from "../remote.js";
import { widgetScript } from "../widget-script.js";
import { Section } from "./Section.js";
import { useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

/** Scriptable widget: a personal token and the script to paste in Scriptable. */
export function WidgetSetup() {
  const sync = useSync();
  const [script, setScript] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "error" | "revoked">("idle");
  const toast = useToast();
  // One token request at a time: a revoke racing a create could leave either outcome.
  const inFlight = useRef(false);
  if (!sync) return null;

  // Without a clipboard (an old browser) the access throws too, and lands in the same error.
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setState("idle");
      toast.show("Script copiado");
    } catch {
      setState("error");
    }
  };

  const run = async (action: "create" | "revoke") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState("busy");
    try {
      const r = await personalToken(sync.client, "widget", action);
      if (!r.ok || (action === "create" && !r.token)) {
        // A failed revoke leaves the token valid: keep the script so the user can retry.
        setState("error");
        return;
      }
      if (action === "create") {
        setScript(widgetScript(window.location.origin, r.token as string));
        setState("idle");
      } else {
        setScript(null);
        setState("revoked");
        toast.show("Widget desactivado");
      }
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Section>
      <p className="meta">
        Instalá Scriptable (gratis), creá un script nuevo y pegá el código. Después agregá un widget
        de Scriptable en la pantalla de inicio y elegí ese script. Para la Bandeja, agregá otro y
        escribí «bandeja» en su Parameter. Generar un código nuevo invalida el anterior.
      </p>
      <p className="meta">
        Si ya lo tenías pegado, generá el script de nuevo y pegalo para ver lo nuevo (la Bandeja y
        el aviso de datos viejos).
      </p>
      {script && (
        <textarea
          readOnly
          value={script}
          rows={6}
          aria-label="Script del widget"
          style={{ fontFamily: "monospace", fontSize: 11 }}
        />
      )}
      <Actions>
        {script ? (
          <button type="button" className="btn primary" onClick={() => void copy(script)}>
            Copiar script
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={state === "busy"}
            onClick={() => void run("create")}
          >
            Generar script
          </button>
        )}
        {/* Always available: after a reload the script is gone but the token may live on. */}
        <button
          type="button"
          className="btn"
          disabled={state === "busy"}
          onClick={() => void run("revoke")}
        >
          Desactivar el widget
        </button>
      </Actions>
      {state === "error" && <p className="meta problem">No se pudo. Probá de nuevo.</p>}
    </Section>
  );
}
