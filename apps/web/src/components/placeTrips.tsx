import { useState } from "react";
import { useSync } from "../Connected.js";
import type { Place } from "../model.js";
import { drivingMinutes, minutesBetween, type PlacePair, tripPairs } from "../places.js";
import { computeTravel } from "../remote.js";
import { useStore } from "../store.js";
import { Loading } from "./Loading.js";
import { MinutesInput } from "./MinutesInput.js";
import { label } from "./placeText.js";
import { useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

type Data = ReturnType<typeof useStore>["data"];
type Computed = Awaited<ReturnType<typeof computeTravel>>;

/**
 * Only the trips that exist: the ones with a time (computed when the plan needed them,
 * or typed) and the ones the plan makes that still lack one. Never every combination.
 */
export function listedTrips(data: Data, places: Place[], now: number): PlacePair[] {
  const trips: PlacePair[] = [];
  const known = new Set(places.map((p) => p.id));
  const seen = new Set<string>();
  const add = (t: PlacePair) => {
    const key = `${t.from}>${t.to}`;
    if (seen.has(key) || !known.has(t.from) || !known.has(t.to)) return;
    seen.add(key);
    trips.push({ from: t.from, to: t.to });
  };
  for (const t of data.travelTimes ?? []) add(t);
  for (const t of tripPairs(data, now)) add(t);
  // In the order of the places, whatever its time: a row never jumps while it is edited.
  const at = (id: string) => places.findIndex((p) => p.id === id);
  return trips.sort((a, b) => at(a.from) - at(b.from) || at(a.to) - at(b.to));
}

const nameIn = (places: Place[]) => (id: string) =>
  label(places.find((p) => p.id === id)?.name ?? "?");

function failureText(error: string | undefined): string {
  if (error === "server_not_configured")
    return "Falta la clave de OpenRouteService en el servidor: cargá los tiempos a mano.";
  return error === "unauthorized"
    ? "Se venció tu sesión. Volvé a iniciar sesión y calculá de nuevo, o cargá los minutos a mano."
    : "No pude calcular los tiempos ahora (el servicio de mapas no contestó). Reintentá, o cargá los minutos a mano.";
}

/** What could not be worked out of the trips asked for, in words; empty when all went well. */
function problemsOf(r: Computed, data: Data, places: Place[], trips: PlacePair[]): string[] {
  const name = nameIn(places);
  // Only pairs entered by hand are settled: computed times may be the ones the server
  // just deleted, and it already leaves manual pairs out of `unroutable`.
  const known = (from: string, to: string) =>
    (data.travelTimes ?? []).some((t) => t.manual && t.from === from && t.to === to);
  const incomplete = (id: string) =>
    trips.some((t) => (t.from === id || t.to === id) && !known(t.from, t.to));
  const missing = (r.unroutable ?? [])
    .filter((u) => !known(u.from, u.to))
    .map((u) => `${name(u.from)} → ${name(u.to)}`);
  const unknown = (r.ungeocoded ?? []).filter(incomplete).map(name);
  const noAddress = (r.noAddress ?? []).filter(incomplete).map(name);
  return [
    noAddress.length ? `Sin dirección: ${noAddress.join(", ")}` : "",
    unknown.length ? `no encontré la dirección de ${unknown.join(", ")}` : "",
    missing.length ? `sin ruta en auto para ${missing.join(", ")}` : "",
  ].filter(Boolean);
}

/** Working out the listed trips on the server: busy, what went wrong, whether to retry. */
export function useComputeTravel(places: Place[], trips: PlacePair[]) {
  const { data } = useStore();
  const sync = useSync();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The last try failed for a reason that trying again can fix.
  const [retry, setRetry] = useState(false);
  const compute = async () => {
    if (!sync) return;
    setBusy(true);
    setNote(null);
    setRetry(false);
    // An address just edited must reach the database before the server reads it.
    if (!(await sync.flush())) {
      setBusy(false);
      setRetry(true);
      setNote("Hay cambios sin guardar (¿sin conexión?). Reintentá cuando se sincronicen.");
      return;
    }
    // The trips listed here, not every pair of places.
    const r = await computeTravel(sync.client, trips);
    setBusy(false);
    if (!r.ok) {
      setRetry(r.error !== "server_not_configured" && r.error !== "unauthorized");
      setNote(failureText(r.error));
      return;
    }
    const problems = problemsOf(r, data, places, trips);
    // Problems stay by the button; success is the app's one notice.
    if (problems.length) setNote(`${problems.join("; ")}: cargá esos minutos a mano.`);
    else toast.show(`${r.pairs ?? 0} tiempos calculados`);
    await sync.syncNow();
  };
  return { sync, busy, note, retry, compute };
}

function tripRow(
  { from, to }: PlacePair,
  data: Data,
  name: (id: string) => string,
  dispatch: ReturnType<typeof useStore>["dispatch"],
) {
  const auto = (data.travelTimes ?? []).find((t) => t.from === from && t.to === to);
  return (
    <div key={`${from}>${to}`} className="check" style={{ flexWrap: "wrap" }}>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {name(from)} → {name(to)}
        {auto && !auto.manual && <span className="meta place-aliases">calculado</span>}
      </span>
      <MinutesInput
        label={`Minutos de ${name(from)} a ${name(to)}`}
        value={minutesBetween(data, from, to)}
        placeholder={drivingMinutes(data, from, to)}
        onCommit={(minutes) => {
          dispatch({ type: "travelTime", from, to, minutes });
        }}
        onClear={() => {
          dispatch({ type: "forgetTravelTime", from, to });
        }}
      />
    </div>
  );
}

/** «Minutos en auto»: the trips in use, one typed by hand, and working them out again. */
export function tripsFold(
  places: Place[],
  trips: PlacePair[],
  travel: ReturnType<typeof useComputeTravel>,
  store: { data: Data; dispatch: ReturnType<typeof useStore>["dispatch"] },
) {
  const { data, dispatch } = store;
  const { sync, busy, note, retry, compute } = travel;
  const name = nameIn(places);
  return (
    <details className="fold">
      <summary>
        Minutos en auto <span className="meta">{trips.length}</span>
      </summary>
      <p className="meta">
        Se calculan solos cuando el plan necesita un viaje entre dos lugares. Acá están solo los que
        usás; corregí a mano el que esté mal.
      </p>
      {trips.map((t) => tripRow(t, data, name, dispatch))}
      {trips.length === 0 && <p className="meta">Todavía no hay ningún viaje entre lugares.</p>}
      <AddTrip
        places={places}
        onAdd={(from, to, minutes) => {
          dispatch({ type: "travelTime", from, to, minutes });
        }}
      />
      {sync && trips.length > 0 && (
        <Actions>
          <button type="button" className="btn" disabled={busy} onClick={() => void compute()}>
            {busy ? "Calculando…" : retry ? "Reintentar" : "Calcular de nuevo"}
          </button>
        </Actions>
      )}
      {busy && <Loading kind="travel" label="Calculando traslados entre tus lugares" inline />}
      {note && <p className="meta problem">{note}</p>}
    </details>
  );
}

/** A driving time typed by hand for a trip that is not on the list yet. */
function AddTrip({
  places,
  onAdd,
}: {
  places: Place[];
  onAdd: (from: string, to: string, minutes: number) => void;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const name = (id: string) => label(places.find((p) => p.id === id)?.name ?? "?");
  const ready = !!from && !!to && from !== to;
  return (
    <fieldset className="add-trip">
      <legend className="meta">Cargar un tiempo a mano</legend>
      <select
        aria-label="Desde"
        value={from}
        onChange={(e) => {
          setFrom(e.target.value);
        }}
      >
        <option value="">Desde…</option>
        {places.map((p) => (
          <option key={p.id} value={p.id}>
            {label(p.name)}
          </option>
        ))}
      </select>
      <select
        aria-label="Hasta"
        value={to}
        onChange={(e) => {
          setTo(e.target.value);
        }}
      >
        <option value="">Hasta…</option>
        {places
          .filter((p) => p.id !== from)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {label(p.name)}
            </option>
          ))}
      </select>
      {ready && (
        <MinutesInput
          key={`${from}>${to}`}
          label={`Minutos nuevos de ${name(from)} a ${name(to)}`}
          value={undefined}
          onCommit={(minutes) => {
            onAdd(from, to, minutes);
            setFrom("");
            setTo("");
          }}
        />
      )}
    </fieldset>
  );
}
