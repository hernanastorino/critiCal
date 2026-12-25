import { useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { personalToken } from "../remote.js";
import { Section } from "./Section.js";
import { useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

/** Rejects, instead of throwing, in a browser without a clipboard. */
async function toClipboard(text: string) {
  await navigator.clipboard.writeText(text);
}

/** Claude reads and edits the user's data with a personal code (`/api/mcp`). */
export function AgentSetup() {
  const sync = useSync();
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const toast = useToast();
  // One request at a time: a revoke racing a create could leave either outcome.
  const inFlight = useRef(false);
  if (!sync) return null;

  const failed = () => {
    inFlight.current = false;
    setState("error");
  };

  const copy = (code: string) => {
    toClipboard(code).then(() => {
      setState("idle");
      toast.show("Código copiado");
    }, failed);
  };

  const run = (action: "create" | "revoke") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setState("busy");
    personalToken(sync.client, "mcp", action).then((r) => {
      if (!r.ok || (action === "create" && !r.token)) {
        failed();
        return;
      }
      inFlight.current = false;
      setToken(action === "create" ? (r.token ?? null) : null);
      setState("idle");
      if (action === "revoke") toast.show("Claude desconectado");
    }, failed);
  };

  return (
    <Section>
      <p className="meta">
        Con este código Claude puede ver y cambiar casi todo lo tuyo en critiCal: el plan, tu
        calendario, materias, rutinas, lugares con sus direcciones y ajustes. Quien lo tenga puede
        hacer lo mismo: no lo compartas ni lo pegues en un chat.
      </p>
      <p className="meta">
        Se muestra una sola vez. Generar uno nuevo invalida el anterior. Los cambios de Claude se
        deshacen con ↶, como los tuyos.
      </p>
      {token && <input readOnly type="password" value={token} aria-label="Código para Claude" />}
      <Actions>
        {token ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              copy(token);
            }}
          >
            Copiar código
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={state === "busy"}
            onClick={() => {
              run("create");
            }}
          >
            Generar código
          </button>
        )}
        {/* Always available: after a reload the code is gone from here but may live on. */}
        <button
          type="button"
          className="btn"
          disabled={state === "busy"}
          onClick={() => {
            run("revoke");
          }}
        >
          Desconectar a Claude
        </button>
      </Actions>
      {state === "error" && <p className="meta problem">No se pudo. Probá de nuevo.</p>}
    </Section>
  );
}
