import { useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { personalToken } from "../remote.js";
import { Section } from "./Section.js";
import { useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

/** Claude reads and edits the user's data with a personal code (`/api/mcp`). */
export function AgentSetup() {
  const sync = useSync();
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const toast = useToast();
  // One request at a time: a revoke racing a create could leave either outcome.
  const inFlight = useRef(false);
  if (!sync) return null;

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setState("idle");
      toast.show("Código copiado");
    } catch {
      setState("error");
    }
  };

  const run = async (action: "create" | "revoke") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState("busy");
    try {
      const r = await personalToken(sync.client, "mcp", action);
      if (!r.ok || (action === "create" && !r.token)) {
        setState("error");
        return;
      }
      setToken(action === "create" ? (r.token as string) : null);
      setState("idle");
      if (action === "revoke") toast.show("Claude desconectado");
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Section>
      <p className="meta">
        Con este código Claude puede ver tus materias y tu plan, cargar evaluaciones con sus temas y
        anotar lo que estudiaste. Quien lo tenga puede hacer lo mismo: no lo compartas ni lo pegues
        en un chat.
      </p>
      <p className="meta">
        Se muestra una sola vez. Generar uno nuevo invalida el anterior. Los cambios de Claude se
        deshacen con ↶, como los tuyos.
      </p>
      {token && <input readOnly type="password" value={token} aria-label="Código para Claude" />}
      <Actions>
        {token ? (
          <button type="button" className="btn primary" onClick={() => void copy(token)}>
            Copiar código
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={state === "busy"}
            onClick={() => void run("create")}
          >
            Generar código
          </button>
        )}
        {/* Always available: after a reload the code is gone from here but may live on. */}
        <button
          type="button"
          className="btn"
          disabled={state === "busy"}
          onClick={() => void run("revoke")}
        >
          Desconectar a Claude
        </button>
      </Actions>
      {state === "error" && <p className="meta problem">No se pudo. Probá de nuevo.</p>}
    </Section>
  );
}
