import { type ReactNode, useEffect, useState } from "react";
import { useSync } from "../Connected.js";
import { stripInvisible } from "../limits.js";
import { ATTRIBUTION } from "../transit.js";
import { ChevronRight, SettingsIcons as I } from "./icons.js";

/** Where the bus times come from (SPEC §15) and the privacy policy. */
export function About() {
  return (
    <>
      <p className="meta">{ATTRIBUTION} Son horarios teóricos, sin tiempo real.</p>
      <a
        className="settings-row"
        aria-label="Política de privacidad (se abre en otra pestaña)"
        href="/privacy.html"
        target="_blank"
        rel="noreferrer"
      >
        <span className="settings-icon">
          <I.shield />
        </span>
        <span className="settings-label">Política de privacidad</span>
        <ChevronRight />
      </a>
    </>
  );
}

export function Row({
  icon: Icon,
  label,
  value,
  danger,
  onClick,
  rowRef,
}: {
  icon: () => ReactNode;
  label: string;
  value?: string;
  danger?: boolean;
  onClick: () => void;
  rowRef?: (el: HTMLButtonElement | null) => void;
}) {
  return (
    <button
      ref={rowRef}
      type="button"
      className={`settings-row${danger ? " danger" : ""}`}
      // VoiceOver reads «Calendarios, Google ✓», not the two run together.
      aria-label={value ? `${label}, ${value}` : label}
      onClick={onClick}
    >
      <span className="settings-icon">
        <Icon />
      </span>
      <span className="settings-label">{label}</span>
      {value && <span className="settings-value">{value}</span>}
      <ChevronRight />
    </button>
  );
}

/** What a screen reader hears after each keystroke in the search. */
export const matches = (n: number) =>
  n === 0 ? "Ningún ajuste coincide" : n === 1 ? "1 ajuste coincide" : `${n} ajustes coinciden`;

/** The search's answer: the matching rows, or that there are none. */
export function Results({
  rows,
  query,
  onClear,
}: {
  rows: ReactNode[];
  query: string;
  onClear: () => void;
}) {
  return (
    <section aria-label="Resultados">
      {rows.length ? (
        <div className="settings-group">{rows}</div>
      ) : (
        <p className="meta">No hay ningún ajuste con «{stripInvisible(query)}».</p>
      )}
      <button type="button" className="btn small" onClick={onClear}>
        {rows.length ? "Limpiar búsqueda" : "Ver todos los ajustes"}
      </button>
    </section>
  );
}

/** Whether this account owns the app (it alone sees Invitaciones). */
export function useOwner(): boolean {
  const client = useSync()?.client;
  const [owner, setOwner] = useState(false);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    void Promise.resolve()
      .then(() => client.rpc("is_owner"))
      .then(({ data }) => {
        if (!cancelled) setOwner(data === true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client]);
  return owner;
}
