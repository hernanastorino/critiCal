import { type Dispatch, useEffect, useId, useRef, useState } from "react";
import { useSync } from "../Connected.js";
import { normalize } from "../calendars.js";
import { closeIdlePlace, dropDrafts, useDraft } from "../drafts.js";
import { dayDate } from "../format.js";
import { useFreshSave } from "../freshSave.js";
import {
  ADDRESS_MAX,
  ALIASES_FIELD_MAX,
  ALIASES_MAX,
  BACKUP_TEXT_MAX,
  isBlank,
  NAME_MAX,
  stripInvisible,
} from "../limits.js";
import { newId, type Place, type PlanVersion, type Spot, type TravelMode } from "../model.js";
import {
  aliasRoom,
  aliasTaken,
  drivingMinutes,
  eventText,
  keepableEvents,
  keptTravel,
  minutesBetween,
  nameTaken,
  noAliasRoom,
  type PlacePair,
  placeNamed,
  sameName,
  tripPairs,
} from "../places.js";
import { computeTravel } from "../remote.js";
import { useStore } from "../store.js";
import { BusRoutesList } from "./BusRoutesList.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { Marks } from "./icons.js";
import { Loading } from "./Loading.js";
import { PlaceSearch } from "./PlaceSearch.js";
import { Section } from "./Section.js";
import { useScreenEscape } from "./settingsHistory.js";
import { useToast } from "./Toast.js";
import { Actions, FieldRow, QuantityInput, TextField } from "./ui/field.js";

const blank = (): Place => ({ id: newId(), name: "", aliases: [] });

/** A place whose name is only invisible characters (seeded data) still shows as a row. */
const label = (name: string) => (isBlank(name) ? "Sin nombre" : name);

/** Looks like a map address: letters, a door number and at least two words. */
const looksLikeAddress = (text: string) =>
  /\p{L}/u.test(text) && /\d/.test(text) && text.split(" ").length >= 2;

/**
 * The street address, one line: `address`, else the longest alias that looks like one (the
 * location Google Calendar gave an event). Never the other aliases or event names.
 */
export const placeAddress = (p: Place): string | undefined => {
  const clean = (t: string) => stripInvisible(t).replace(/\s+/g, " ").trim();
  const own = clean(p.address ?? "");
  if (own) return own;
  const found = p.aliases.map(clean).filter(looksLikeAddress);
  return found.sort((x, y) => y.length - x.length).at(0);
};

/** Saved places and the driving times between them. */
export function Places() {
  const { data, now, dispatch } = useStore();
  const sync = useSync();
  const places = data.places ?? [];
  // Once, before the form is read: one left untouched does not come back (as in Rutinas).
  useState(closeIdlePlace);
  const [held, setEditing] = useDraft<Place | null>("places:editing", () => null);
  // The id of the saved place the form was opened on (null: a new one).
  const [from, setFrom] = useDraft<string | null>("places:from", () => null);
  const startEditing = (p: Place) => {
    setFrom(p.id);
    setEditing(p);
  };
  const stopEditing = () => {
    setFrom(null);
    setEditing(null);
  };
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // The last try failed for a reason that trying again can fix.
  const [retry, setRetry] = useState(false);
  const toast = useToast();
  // A place that was being edited and is gone (deleted from another device): there is nothing
  // to save over, so what was typed is dropped and the list says so (SPEC §18.21).
  const vanished = held !== null && from === held.id && !places.some((p) => p.id === held.id);
  const editing = vanished ? null : held;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the place vanishes
  useEffect(() => {
    if (!vanished || !held) return;
    dropDrafts(`place:${held.id}`);
    stopEditing();
    toast.show("Este lugar ya no existe.");
  }, [vanished]);
  const kept = data.events.flatMap((event) => {
    const minutes = keptTravel(data, event);
    return minutes === undefined ? [] : [{ event, minutes }];
  });

  // Only the trips that exist: the ones with a time (computed when the plan needed them,
  // or typed) and the ones the plan makes that still lack one. Never every combination.
  const trips: PlacePair[] = [];
  {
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
    trips.sort((a, b) => at(a.from) - at(b.from) || at(a.to) - at(b.to));
  }
  /** Saves a place. There is one home only: the form never offers a second one. */
  const savePlace = (place: Place) => {
    dispatch({ type: "savePlace", place });
  };
  const placeName = (id: string) => label(places.find((p) => p.id === id)?.name ?? "?");
  // Addresses and titles marked «sin traslado», as an event says them (if one still does).
  const skipped = (data.noTravel ?? []).map((key) => {
    const event = data.events.find((e) => normalize(eventText(e)) === key);
    return { key, text: event ? eventText(event) : key };
  });
  const eventSpots = (data.spots ?? []).length + kept.length + skipped.length;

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
      setNote(
        r.error === "server_not_configured"
          ? "Falta la clave de OpenRouteService en el servidor: cargá los tiempos a mano."
          : r.error === "unauthorized"
            ? "Se venció tu sesión. Volvé a iniciar sesión y calculá de nuevo, o cargá los minutos a mano."
            : "No pude calcular los tiempos ahora (el servicio de mapas no contestó). Reintentá, o cargá los minutos a mano.",
      );
      return;
    }
    const name = (id: string) => label(places.find((p) => p.id === id)?.name ?? "?");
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
    const problems = [
      noAddress.length ? `Sin dirección: ${noAddress.join(", ")}` : "",
      unknown.length ? `no encontré la dirección de ${unknown.join(", ")}` : "",
      missing.length ? `sin ruta en auto para ${missing.join(", ")}` : "",
    ].filter(Boolean);
    // Problems stay by the button; success is the app's one notice.
    if (problems.length) setNote(`${problems.join("; ")}: cargá esos minutos a mano.`);
    else toast.show(`${r.pairs ?? 0} tiempos calculados`);
    await sync.syncNow();
  };

  return (
    <Section>
      <p className="meta" id="places-intro" tabIndex={-1}>
        El plan reserva el viaje antes y después de cada evento con ubicación.
      </p>
      {places.length === 0 && !editing && (
        <p className="meta" id="places-empty">
          Todavía no guardaste ningún lugar. Empezá por tu casa: el plan la usa para calcular cada
          traslado.
        </p>
      )}
      {places.map((p) =>
        editing?.id === p.id ? (
          // The form opens where its place is, not at the end of the list.
          <PlaceForm
            key={p.id}
            place={editing}
            onCancel={() => {
              stopEditing();
            }}
            onSave={(place) => {
              savePlace(place);
              stopEditing();
              refocusPlace(place.id);
            }}
            onDelete={() => {
              const times = (data.travelTimes ?? []).filter(
                (t) => t.from === p.id || t.to === p.id,
              );
              let version: PlanVersion | undefined;
              dispatch({ type: "deletePlace", placeId: p.id }, (after) => {
                version = after.planHistory?.at(-1);
              });
              dropDrafts(`place:${p.id}`);
              stopEditing();
              toast.show(`${short(label(p.name))} borrado`, {
                // Its times typed by hand come back; computed ones are worked out again.
                undo: () => {
                  dispatch({ type: "restorePlace", place: p, times, only: version });
                },
              });
              refocus("places-intro");
            }}
          />
        ) : (
          <div key={p.id} id={`place-${p.id}`} tabIndex={-1} className="check place-row">
            <span className="place-text">
              <span className="place-line">
                <span className="place-name">
                  {p.isHome && <Marks.home />}
                  <span className="place-label" title={label(p.name)}>
                    {label(p.name)}
                  </span>
                </span>
                <span className="place-mode" aria-hidden="true">
                  {" · "}
                </span>
                <span
                  className="place-mode"
                  role="img"
                  aria-label={p.travelMode === "bus" ? "Ómnibus" : "Auto"}
                  title={p.travelMode === "bus" ? "Ómnibus" : "Auto"}
                >
                  {p.travelMode === "bus" ? <Marks.bus /> : <Marks.car />}
                </span>
              </span>
              {placeAddress(p) && <span className="meta place-addr">{placeAddress(p)}</span>}
            </span>
            <button
              type="button"
              className="btn small"
              aria-label={`Editar ${label(p.name)}`}
              onClick={() => {
                startEditing(p);
              }}
            >
              Editar
            </button>
          </div>
        ),
      )}
      {editing && !places.some((p) => p.id === editing.id) ? (
        <PlaceForm
          key={editing.id}
          place={editing}
          onCancel={() => {
            stopEditing();
          }}
          onSave={(place) => {
            savePlace(place);
            stopEditing();
            refocusPlace(place.id);
          }}
        />
      ) : (
        <Actions>
          <button
            type="button"
            id="add-place"
            className="btn"
            onClick={() => {
              setEditing(blank());
            }}
          >
            Agregar lugar
          </button>
        </Actions>
      )}

      {eventSpots > 0 && (
        // Closed unless asked for: an address that already has its minutes needs nothing.
        <details className="fold">
          <summary>
            Direcciones de eventos <span className="meta">{eventSpots}</span>
          </summary>
          {(data.spots ?? []).length > 0 && (
            <>
              <p className="meta" id="spots" tabIndex={-1}>
                Se usan para el traslado. Guardá solo las que repitas.
              </p>
              {(data.spots ?? []).map((spot) => (
                <SpotRow key={spot.key} spot={spot} />
              ))}
            </>
          )}
          {kept.length > 0 && (
            <>
              <div className="title form-title" id="kept-travel" tabIndex={-1}>
                Traslados de eventos sin dirección
              </div>
              <p className="meta">
                Minutos que quedaron al eliminar una dirección. El plan los sigue contando.
              </p>
              {kept.map(({ event, minutes }) => (
                <div key={event.id} className="check" style={{ flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                    {event.title}
                    <span className="meta flush nowrap">
                      {" "}
                      · {dayDate(data.settings.timezone, event.start)}
                    </span>
                  </span>
                  <MinutesInput
                    label={`Minutos desde casa para ${short(event.title)}, ${dayDate(data.settings.timezone, event.start)}`}
                    value={minutes}
                    onCommit={(m) => {
                      dispatch({ type: "eventTravelMinutes", eventId: event.id, minutes: m });
                    }}
                    onClear={() => {
                      dispatch({ type: "eventTravelMinutes", eventId: event.id, minutes: null });
                    }}
                  />
                  <button
                    type="button"
                    className="btn small"
                    aria-label={`Olvidar el traslado de ${short(event.title)}, ${dayDate(data.settings.timezone, event.start)}`}
                    onClick={() => {
                      const before = data.eventTravel?.[event.id];
                      dispatch({ type: "eventTravelMinutes", eventId: event.id, minutes: null });
                      toast.show(`Traslado de ${short(event.title)} olvidado`, {
                        undo: () =>
                          before &&
                          dispatch({
                            type: "eventTravelMinutes",
                            eventId: event.id,
                            minutes: before.minutes,
                          }),
                      });
                    }}
                  >
                    Olvidar
                  </button>
                </div>
              ))}
            </>
          )}
          {skipped.length > 0 && (
            <>
              <div className="title form-title" id="no-travel" tabIndex={-1}>
                Sin traslado
              </div>
              <p className="meta">
                Direcciones que olvidaste o marcaste sin traslado: el plan no cuenta viaje para sus
                eventos.
              </p>
              {skipped.map(({ key, text }) => (
                <div key={key} className="check" style={{ flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }} title={text}>
                    {short(text, 120)}
                  </span>
                  <button
                    type="button"
                    className="btn small"
                    aria-label={`Volver a contar el traslado de ${short(text)}`}
                    onClick={() => {
                      dispatch({ type: "countTravel", text: key });
                      toast.show(`El traslado de ${short(text)} vuelve a contar`);
                      refocus("no-travel");
                    }}
                  >
                    Volver a contar
                  </button>
                </div>
              ))}
            </>
          )}
        </details>
      )}

      {places.length > 1 && (
        <details className="fold">
          <summary>
            Minutos en auto <span className="meta">{trips.length}</span>
          </summary>
          <p className="meta">
            Se calculan solos cuando el plan necesita un viaje entre dos lugares. Acá están solo los
            que usás; corregí a mano el que esté mal.
          </p>
          {trips.map(({ from, to }) => {
            const auto = (data.travelTimes ?? []).find((t) => t.from === from && t.to === to);
            return (
              <div key={`${from}>${to}`} className="check" style={{ flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                  {placeName(from)} → {placeName(to)}
                  {auto && !auto.manual && <span className="meta place-aliases">calculado</span>}
                </span>
                <MinutesInput
                  label={`Minutos de ${placeName(from)} a ${placeName(to)}`}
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
          })}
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
      )}

      <BusRoutesList places={places} />
    </Section>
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

type Problem = "bad" | "capped" | null;
type Change = "clear" | { minutes: number } | null;

/** What leaving a minutes field does: the change to make, the note to show, whether the draft is done. */
function settleMinutes(draft: string, value: number | undefined, canClear: boolean) {
  const none: { change: Change; problem: Problem; done: boolean } = {
    change: null,
    problem: null,
    done: true,
  };
  if (draft.trim() === "") {
    return canClear && value !== undefined ? { ...none, change: "clear" as const } : none;
  }
  // Not minutes: the field says so instead of quietly going back.
  if (!/^\s*\d+(?:[.,]\d+)?\s*$/.test(draft))
    return { ...none, problem: "bad" as Problem, done: false };
  // Whole minutes up to a day: «12.5», «1e9» or «99999» would not even fit a backup.
  const n = Math.round(Number(draft.replace(",", ".")));
  const minutes = Math.min(1440, n);
  return {
    change: minutes === value ? null : { minutes },
    problem: (n > 1440 ? "capped" : null) as Problem,
    done: true,
  };
}

const problemText = (problem: "bad" | "capped") =>
  problem === "bad" ? "Minutos de 0 a 1440, solo cifras." : "El máximo es 1440 minutos (un día).";

/** What the field says about itself: marked and tied to its note while there is one. */
const minutesAttrs = (problem: Problem, errorId: string) => ({
  "aria-invalid": problem === "bad" ? true : undefined,
  "aria-describedby": problem ? errorId : undefined,
  title: problem === "bad" ? "Poné minutos de 0 a 1440, solo cifras" : undefined,
});

/** Makes the change a settled field asks for. */
function applyChange(change: Change, onCommit: (minutes: number) => void, onClear?: () => void) {
  if (change === "clear") onClear?.();
  else if (change) onCommit(change.minutes);
}

const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") e.currentTarget.blur();
};

/** The note under a minutes field, on a line of its own: next to it, it squeezed the row's name. */
function MinutesNote({ problem, id }: { problem: Problem; id: string }) {
  if (!problem) return null;
  return (
    <span className="meta flush problem full-line last" id={id} role="alert">
      {problemText(problem)}
    </span>
  );
}

/**
 * Minutes field: shows the stored value until the user types; from then on their draft
 * wins, so a time computed meanwhile never replaces what is being typed, and an
 * untouched field never turns a computed time into a manual one. Emptied, it forgets the
 * value when the row has `onClear`; past a day it says where the limit is.
 */
export function MinutesInput({
  label,
  value,
  placeholder,
  onCommit,
  onClear,
}: {
  label: string;
  value: number | undefined;
  /** What the plan uses when nothing is saved (an estimate, or the way back's minutes). */
  placeholder?: number;
  onCommit: (minutes: number) => void;
  onClear?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const errorId = useId();
  const commit = () => {
    if (draft === null) return;
    const settled = settleMinutes(draft, value, !!onClear);
    setProblem(settled.problem);
    if (!settled.done) return;
    applyChange(settled.change, onCommit, onClear);
    setDraft(null);
  };
  const typing = (text: string) => {
    setProblem(null);
    setDraft(text);
  };
  return (
    <>
      <QuantityInput
        name={label}
        unit="min"
        // Text, not number: Safari drops a decimal comma from number fields (12,5 → 125).
        type="text"
        inputMode="decimal"
        {...minutesAttrs(problem, errorId)}
        value={draft ?? (value === undefined ? "" : String(value))}
        placeholder={placeholder === undefined ? undefined : String(placeholder)}
        onChange={(e) => {
          typing(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={blurOnEnter}
      />
      <MinutesNote problem={problem} id={errorId} />
    </>
  );
}

/** Said under the aliases field when one is already another place's name or alias. */
function AliasTaken({ id, alias }: { id: string; alias?: string }) {
  if (!alias) return null;
  return (
    <p className="meta problem" id={id} role="alert">
      «{alias}» ya es el nombre o un alias de otro lugar: elegí otro.
    </p>
  );
}

type PlaceField = "name" | "address" | "aliases";

/** A message of the form, under the field it is about. */
function FieldProblem({ id, text }: { id: string; text?: string }) {
  return text ? (
    <p className="meta problem" id={id} role="alert">
      {text}
    </p>
  ) : null;
}

/** What is wrong with the aliases as typed, or "": the database's limits for a place. */
function aliasesProblem(typed: string): string {
  const list = typed.split(",").map((a) => a.trim());
  if (list.some((a) => a.length > BACKUP_TEXT_MAX))
    return `Cada alias tiene como máximo ${BACKUP_TEXT_MAX} caracteres.`;
  if (list.filter((a) => a !== "").length > ALIASES_MAX)
    return `Un lugar tiene como máximo ${ALIASES_MAX} alias.`;
  return typed.length > ALIASES_FIELD_MAX
    ? `Los alias suman como máximo ${ALIASES_FIELD_MAX} caracteres.`
    : "";
}

/** What is wrong with the place form, if anything: one message, said under its field, and whether it blocks saving. */
function placeProblem(x: {
  form: { name: string; address: string; aliases: string };
  taken: boolean;
  aliasDup?: string;
  empty: boolean;
  tried: boolean;
}): { said: Partial<Record<PlaceField, string>>; blocked: boolean; field: PlaceField } {
  const { form, taken, aliasDup, empty, tried } = x;
  const aliasIssue = aliasesProblem(form.aliases);
  // The fields stop at their limits as you type; a pasted or restored draft is checked here.
  const longName = form.name.trim().length > NAME_MAX;
  const longAddress = form.address.trim().length > ADDRESS_MAX;
  const blocked = [empty, taken, aliasDup, aliasIssue, longName, longAddress].some(Boolean);
  // Top to bottom, as the fields are.
  const messages: [boolean, PlaceField, string][] = [
    [taken, "name", "Ya tenés un lugar con ese nombre: elegí otro o editá ese."],
    [longName, "name", `El nombre tiene como máximo ${NAME_MAX} caracteres.`],
    [empty && (tried || form.name !== ""), "name", "Poné un nombre para el lugar."],
    [longAddress, "address", `La dirección tiene como máximo ${ADDRESS_MAX} caracteres.`],
    [aliasIssue !== "", "aliases", aliasIssue],
  ];
  // The first field, top to bottom, that stops the save: where the keyboard goes on «Guardar».
  const field = empty || taken || longName ? "name" : longAddress ? "address" : "aliases";
  const found = messages.filter(([on]) => on).slice(0, 1);
  return { said: Object.fromEntries(found.map(([, at, text]) => [at, text])), blocked, field };
}

function PlaceForm({
  place,
  onSave,
  onCancel,
  onDelete,
}: {
  place: Place;
  onSave: (p: Place) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const fresh = () => ({
    name: place.name,
    address: place.address ?? "",
    aliases: place.aliases.join(", "),
    isHome: !!place.isHome,
    travelMode: (place.travelMode ?? "car") as TravelMode,
  });
  const [form, setForm, saved, dirty] = useDraft(`place:${place.id}`, fresh);
  const { name, address, aliases, isHome, travelMode } = form;
  const setName = (v: string) => {
    setForm({ ...form, name: v });
  };
  const setAddress = (v: string) => {
    setForm({ ...form, address: v });
  };
  const setAliases = (v: string) => {
    setForm({ ...form, aliases: v });
  };
  const setIsHome = (v: boolean) => {
    setForm({ ...form, isHome: v });
  };
  // Done with the form: what was typed is not kept.
  const finish = () => {
    saved(fresh());
  };
  // «Cancelar» with something typed asks before throwing it away (as ✕ and Escape do).
  const [leaving, setLeaving] = useState(false);
  const cancel = () => {
    if (dirty) {
      setLeaving(true);
      return;
    }
    finish();
    onCancel();
  };
  // Escape on the form goes back to the list of places, asking first when it is half filled.
  useScreenEscape(cancel);
  const { data } = useStore();
  const taken = nameTaken(data.places ?? [], name, place.id);
  const aliasDup = aliasTaken(data.places ?? [], aliases, place.id);
  // Only one home: with another place already marked, the switch is not offered.
  const otherHome = (data.places ?? []).find((p) => p.isHome && p.id !== place.id);
  const makesHome = isHome && !otherHome;
  // A tap on a greyed «Guardar» says why; an empty name is only an error after that.
  const [tried, setTried] = useState(false);
  const empty = isBlank(name);
  const { said, blocked, field } = placeProblem({ form, taken, aliasDup, empty, tried });
  // Bus times are worked out from the addresses: without one there is nothing to compute.
  const noAddress = travelMode === "bus" && isBlank(address);
  const nameField = useRef<HTMLInputElement>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const aliasField = useRef<HTMLInputElement>(null);
  const fields = { name: nameField, address: addressField, aliases: aliasField };
  // Opened from «Agregar lugar» or «Editar»: the keyboard lands on the first field.
  useEffect(() => nameField.current?.focus(), []);
  // Brought back from a draft: saving first reads the database again, so a name another device
  // took meanwhile is said in its field (SPEC §18.21).
  const restored = useRef(dirty).current;
  // Editing a place that was saved: it is read again before saving, and one that another tab
  // deleted is not written back (the list says it is gone, SPEC §18.25).
  const existed = useRef((data.places ?? []).some((p) => p.id === place.id)).current;
  const submit = () => {
    if (existed && !(data.places ?? []).some((p) => p.id === place.id)) return;
    if (blocked) {
      setTried(true);
      fields[field].current?.focus();
      return;
    }
    finish();
    onSave({
      ...place,
      name: stripInvisible(name),
      address: isBlank(address) ? undefined : address.trim(),
      // A new address needs geocoding again.
      ...((isBlank(address) ? "" : address.trim()) !== (place.address ?? "")
        ? { lat: undefined, lon: undefined }
        : {}),
      // «casa, CASA, casa» is one alias.
      aliases: aliases
        .split(",")
        .map((a) => a.trim())
        .filter(
          (a, i, all) =>
            a &&
            all.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i &&
            // Its own name is not another way to call it.
            !sameName(a, name),
        ),
      isHome: makesHome || undefined,
      travelMode: travelMode === "bus" ? "bus" : undefined,
    });
  };
  const saveFresh = useFreshSave(restored, submit, existed);
  return (
    <div className="card">
      <TextField
        label="Nombre"
        inputRef={nameField}
        value={name}
        maxLength={NAME_MAX}
        onChange={(e) => {
          setName(e.target.value);
        }}
        placeholder="Facu"
        invalid={!!said.name}
        errorId={`taken-${place.id}`}
      />
      <FieldProblem id={`taken-${place.id}`} text={said.name} />
      <TextField
        label="Dirección"
        help="Para calcular los tiempos de viaje."
        inputRef={addressField}
        value={address}
        maxLength={ADDRESS_MAX}
        onChange={(e) => {
          setAddress(e.target.value);
        }}
        placeholder="Julio Herrera y Reissig 565, Montevideo"
        describedBy={noAddress ? `address-${place.id}` : undefined}
        invalid={!!said.address}
        errorId={`long-address-${place.id}`}
      />
      <FieldProblem id={`long-address-${place.id}`} text={said.address} />
      {noAddress && (
        <p className="meta problem" id={`address-${place.id}`}>
          Sin dirección no se puede calcular el viaje en ómnibus: poné la dirección de este lugar.
        </p>
      )}
      <TextField
        label="Alias"
        help="Otros nombres del lugar en tus eventos, separados por coma."
        inputRef={aliasField}
        value={aliases}
        maxLength={ALIASES_FIELD_MAX}
        onChange={(e) => {
          setAliases(e.target.value);
        }}
        placeholder="FING, Facultad"
        invalid={!!(aliasDup ?? said.aliases)}
        errorId={`alias-taken-${place.id}`}
        describedBy={said.aliases ? `long-alias-${place.id}` : undefined}
      />
      <AliasTaken id={`alias-taken-${place.id}`} alias={aliasDup} />
      <FieldProblem id={`long-alias-${place.id}`} text={said.aliases} />
      <fieldset className="field mode-set">
        <legend>Cómo llegar ahí (por defecto)</legend>
        <div className="day-chips">
          {(["car", "bus"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`chip${travelMode === m ? " on" : ""}`}
              aria-pressed={travelMode === m}
              onClick={() => {
                setForm({ ...form, travelMode: m });
              }}
            >
              {m === "car" ? "Auto" : "Ómnibus"}
            </button>
          ))}
        </div>
        <span className="meta">
          En cada evento lo podés cambiar solo esa vez. Los horarios de ómnibus cubren Montevideo,
          Canelones y San José.
        </span>
      </fieldset>
      {otherHome ? (
        <p className="meta" role="note">
          Tu casa ya es {short(otherHome.name)}: hay una sola. Para cambiarla, desmarcá «Mi casa» en
          ese lugar.
        </p>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={isHome}
            onChange={(e) => {
              setIsHome(e.target.checked);
            }}
          />
          <span>Mi casa</span>
        </label>
      )}
      {/* Always there (empty until something changes), so the fields do not jump while typing. */}
      <p className="meta unsaved-note">{dirty ? "Cambios sin guardar" : ""}</p>
      <Actions>
        <div className="row">
          <button
            type="button"
            className="btn primary"
            aria-disabled={blocked ? true : undefined}
            aria-busy={saveFresh.busy || undefined}
            onClick={saveFresh}
          >
            {saveFresh.busy ? "Guardando…" : "Guardar"}
          </button>
          <button type="button" className="btn" onClick={cancel}>
            Cancelar
          </button>
        </div>
        {onDelete && (
          <button type="button" className="btn danger" onClick={onDelete}>
            Borrar lugar
          </button>
        )}
      </Actions>
      {leaving && (
        <ConfirmDiscard
          onKeep={() => {
            setLeaving(false);
          }}
          onDiscard={() => {
            setLeaving(false);
            finish();
            onCancel();
          }}
        />
      )}
    </div>
  );
}

/** A label-sized piece of a long address or title (a 3000-character one is still read whole). */
const short = (s: string, max = 40) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** After saving a place the keyboard goes to its row, or to «Agregar lugar». */
const refocusPlace = (id: string) =>
  requestAnimationFrame(() =>
    (document.getElementById(`place-${id}`) ?? document.getElementById("add-place"))?.focus(),
  );

/** After a row goes away, the keyboard stays nearby: on the section heading. */
const refocus = (id: string) =>
  requestAnimationFrame(() =>
    (
      document.getElementById(id) ??
      document.getElementById("spots") ??
      document.getElementById("kept-travel") ??
      // The last row went: the top of Lugares is always there.
      document.getElementById("places-intro")
    )?.focus(),
  );

/** An event address in use: its minutes from home, saving it as a place, or forgetting it. */
function SpotRow({ spot }: { spot: Spot }) {
  const { data, dispatch } = useStore();
  const toast = useToast();
  // «Eliminar lugar» keeps the minutes on the events that use it: with none, it would
  // just forget them, so it is not offered.
  const keepable = spot.minutes !== undefined && keepableEvents(data, spot.key).length > 0;
  const [mode, setMode] = useState<"naming" | "picking" | null>(null);
  const cancel = () => {
    setMode(null);
  };
  const assign = (place: Place) => {
    if (!aliasRoom(place, spot.text)) {
      toast.show(noAliasRoom(place));
      return;
    }
    const before = Object.fromEntries(
      Object.entries(data.eventTravel ?? {}).filter(([, t]) => t.key === spot.key),
    );
    dispatch({ type: "locate", text: spot.text, placeId: place.id });
    toast.show(`${short(spot.text)} es «${short(place.name, 24)}»`, {
      undo: () => {
        dispatch({ type: "restoreSpot", spot, before });
      },
    });
    refocus("spots");
  };
  return (
    <div className="check" style={{ flexWrap: "wrap" }}>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }} title={spot.text}>
        {short(spot.text, 120)}
        {spot.failed && <span className="meta flush"> · no encontrada</span>}
      </span>
      <MinutesInput
        label={`Minutos desde casa a ${short(spot.text)}`}
        value={spot.minutes}
        onCommit={(minutes) => {
          dispatch({ type: "spotMinutes", text: spot.text, minutes });
        }}
      />
      {mode === "naming" && <SpotNaming spot={spot} onCancel={cancel} onAssign={assign} />}
      {mode === "picking" && (
        <div className="full-line">
          <PlaceSearch label={`Lugar guardado para ${short(spot.text)}`} onPick={assign} />
          <button type="button" className="btn small" onClick={cancel}>
            Cancelar
          </button>
        </div>
      )}
      {mode === null && (
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn small"
            aria-label={`Guardar como lugar ${short(spot.text)}`}
            onClick={() => {
              setMode("naming");
            }}
          >
            Guardar como lugar
          </button>
          {(data.places ?? []).some((p) => !p.isHome) && (
            <button
              type="button"
              className="btn small"
              aria-label={`${short(spot.text)} es un lugar que ya tenés`}
              onClick={() => {
                setMode("picking");
              }}
            >
              Es un lugar guardado
            </button>
          )}
          {keepable && (
            <button
              type="button"
              className="btn small"
              aria-label={`Eliminar lugar ${short(spot.text)}, conservando los minutos`}
              onClick={() => {
                const eventIds = keepableEvents(data, spot.key);
                const before = Object.fromEntries(
                  eventIds.map((id) => [id, data.eventTravel?.[id]]),
                );
                dispatch({ type: "dropSpotAddress", key: spot.key });
                toast.show(
                  `Dirección borrada · los ${spot.minutes} min de traslado quedan en ${eventIds.length === 1 ? "el evento" : "sus eventos"} y el plan los sigue contando`,
                  {
                    undo: () => {
                      dispatch({ type: "restoreSpot", spot, before });
                    },
                  },
                );
                refocus("kept-travel");
              }}
            >
              Eliminar lugar
            </button>
          )}
          <button
            type="button"
            className="btn small"
            aria-label={`Olvidar ${short(spot.text)} y sus minutos`}
            onClick={() => {
              const before = Object.fromEntries(
                Object.entries(data.eventTravel ?? {}).filter(([, t]) => t.key === spot.key),
              );
              dispatch({ type: "forgetSpot", key: spot.key });
              toast.show(`${short(spot.text)} olvidada · sus eventos quedan sin traslado`, {
                undo: () => {
                  dispatch({ type: "restoreSpot", spot, before });
                },
              });
              refocus("spots");
            }}
          >
            Olvidar
          </button>
        </div>
      )}
      {mode === null && (
        <p className="meta flush full-line">
          {keepable
            ? `«Eliminar lugar» borra la dirección y deja los ${String(spot.minutes)} min en el evento. «Olvidar» la saca y sus eventos quedan sin traslado.`
            : "«Olvidar» la saca y sus eventos quedan sin traslado."}
        </p>
      )}
    </div>
  );
}

/** «Guardar como lugar» for an event address: its name, or the saved place it already is. */
function SpotNaming({
  spot,
  onCancel,
  onAssign,
}: {
  spot: Spot;
  onCancel: () => void;
  onAssign: Dispatch<Place>;
}) {
  const { data, dispatch } = useStore();
  const [name, setName] = useState("");
  const taken = nameTaken(data.places ?? [], name);
  // «Abuela» is already a place: likely this very one, written another way.
  const takenBy = placeNamed(data.places ?? [], name);
  // Spaces or invisible characters only: «Guardar» stays off and says why.
  const blank = name !== "" && isBlank(name);
  const takenId = useId();
  const saveSpot = () => {
    if (!isBlank(name) && !taken) dispatch({ type: "saveSpot", key: spot.key, name });
  };

  return (
    <>
      <FieldRow className="full-line">
        <TextField
          label="Nombre del lugar"
          name={`Nombre para ${short(spot.text)}`}
          maxLength={NAME_MAX}
          // Opening «Guardar como lugar» goes straight to typing the name.
          inputRef={(el) => {
            el?.focus();
          }}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
              return;
            }
            if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            saveSpot();
          }}
          invalid={taken || blank}
          errorId={takenId}
          placeholder="Casa de Clara"
        />
        <button
          type="button"
          className="btn small"
          disabled={isBlank(name) || taken}
          onClick={saveSpot}
        >
          Guardar
        </button>
        <button type="button" className="btn small" onClick={onCancel}>
          Cancelar
        </button>
      </FieldRow>
      {(taken || blank) && (
        <p className="meta flush problem full-line" id={takenId} role="alert">
          {nameProblem(takenBy, taken)}
        </p>
      )}
      {takenBy && (
        <button
          type="button"
          className="btn small"
          onClick={() => {
            onAssign(takenBy);
          }}
        >
          Es «{short(takenBy.name, 24)}»
        </button>
      )}
    </>
  );
}

/** Why «Guardar» is off: the name is taken (maybe by this same place) or missing. */
function nameProblem(takenBy: Place | undefined, taken: boolean): string {
  if (takenBy)
    return `Ya tenés «${short(takenBy.name, 24)}». Si es el mismo lugar, sumá esta dirección a ese.`;
  return taken ? "Ya tenés un lugar con ese nombre." : "Poné un nombre para el lugar.";
}
