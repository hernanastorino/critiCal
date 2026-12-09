import { clipName, dueDate } from "../format.js";
import { archivedTasks } from "../planning.js";
import { useStore } from "../store.js";
import { useToast } from "./Toast.js";

/** Ajustes → Archivadas: what was archived from a silo, with «Recuperar» (SPEC §16). */
export function Archived() {
  const { data, now, dispatch } = useStore();
  const toast = useToast();
  const tz = data.settings.timezone;
  const archived = archivedTasks(data);
  if (archived.length === 0) {
    return <p className="meta">No archivaste ninguna actividad. Las que archives aparecen acá.</p>;
  }
  return (
    <section className="card" aria-label="Archivadas">
      {archived.map((t) => (
        <div key={t.id} className="row">
          <span style={{ flex: 1 }}>
            {t.title}
            {t.kind !== "habit" && t.deadline !== undefined && (
              <span className="meta" style={{ display: "block" }}>
                {t.deadline <= now ? "Venció el" : "Entrega"} {dueDate(tz, t.deadline, now)}
              </span>
            )}
          </span>
          <button
            type="button"
            className="btn small"
            aria-label={`Recuperar ${t.title}`}
            onClick={() => {
              dispatch({ type: "unarchive", taskId: t.id, status: "active" });
              toast.show(`${clipName(t.title)} recuperada`);
            }}
          >
            Recuperar
          </button>
        </div>
      ))}
    </section>
  );
}
