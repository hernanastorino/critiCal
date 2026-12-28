import { useId, useState } from "react";
import { clipName, dayAndTime } from "../format.js";
import { isBlank } from "../limits.js";
import type { Place } from "../model.js";
import { aliasRoom, noAliasRoom, placeNamed, spotFor, spotKey } from "../places.js";
import { useStore } from "../store.js";
import { isFigure } from "./fields.js";
import { PlaceSearch } from "./PlaceSearch.js";
import { useToast } from "./Toast.js";
import { FieldRow, TextField } from "./ui/field.js";
import { PLAN_KEYS, useUndoable } from "./useUndoable.js";

type Data = ReturnType<typeof useStore>["data"];
type Item = ReturnType<typeof useStore>["unlocated"][number];

/** What is already known of the way to an address. */
function knownMinutes(data: Data, location: string | undefined) {
  const spot = spotFor(data, location);
  const failed = spot?.failed;
  // Worked out by the server for a new address: the plan already counts it.
  const computed = spot && !failed && spot.fresh ? spot.minutes : undefined;
  // Minutes to a guess of where the address is: in the field until something is typed.
  const suggested = spot?.suggested;
  const basis = spot?.basis;
  const suggestion = suggested !== undefined && basis ? { suggested, basis } : undefined;
  return { failed, computed, suggestion };
}

function checkTyped(data: Data, minutes: string, place: { save: boolean; name: string }) {
  const { save, name } = place;
  // «12,5» and «12.5» are both 13 minutes.
  const typed = Math.round(Number(minutes.replace(",", ".")));
  const valid = isFigure(minutes) && typed <= 1440;
  // «Abuela» is already a place: likely this same one, written another way.
  const takenBy = save ? placeNamed(data.places ?? [], name) : undefined;
  const blank = save && isBlank(name);
  // «Usar» is off for lack of a name: say so once the name was touched or the minutes are there.
  const nameMissing = blank && (name !== "" || valid);
  return { typed, valid, takenBy, taken: takenBy !== undefined, blank, nameMissing };
}

/** What «Usar» records, and how its notice says it. */
function minutesAnswer(
  item: Item,
  x: { typed: number; save: boolean; name: string; computed: number | undefined },
) {
  const { typed, save, name } = x;
  const key = spotKey(item.text);
  const message = save
    ? `«${name.trim()}» guardado como lugar`
    : `${String(typed)} min para «${item.event.title}»`;
  // The worked-out minutes, untouched: they stay as computed, only no longer asked about.
  if (x.computed !== undefined && typed === x.computed) {
    const action = save
      ? { type: "saveSpot" as const, key, name }
      : { type: "keepSpot" as const, key };
    return { message, action };
  }
  const action = save
    ? {
        type: "batch" as const,
        label: `guardar ${clipName(name.trim(), 24)}`,
        actions: [
          { type: "spotMinutes" as const, text: item.text, minutes: typed },
          { type: "saveSpot" as const, key, name },
        ],
      }
    : {
        type: "spotMinutes" as const,
        text: item.text,
        minutes: typed,
        label: `usar ${typed} min para ${clipName(item.event.title, 24)}`,
      };
  return { message, action };
}

function locationText(location: string | undefined) {
  if (!location) return " · sin ubicación";
  return ` · ${location.length > 120 ? `${location.slice(0, 120)}…` : location}`;
}

function whereLine(
  tz: string,
  item: Item,
  x: { failed: unknown; suggested: boolean; later?: boolean },
) {
  return (
    <p className="meta">
      {dayAndTime(tz, item.event.start)}
      {locationText(item.event.location)}
      {x.failed ? failedNote(x.suggested) : ""}
      {x.later ? " · sin conexión: lo calculo al volver, o respondé acá" : ""}
    </p>
  );
}

function minutesRow(x: {
  title: string;
  minutes: string;
  setMinutes: (v: string) => void;
  bad: boolean;
  helpId: string;
  hint: string | null;
  onEnter: (e: React.KeyboardEvent) => void;
  canUse: boolean;
  use: () => void;
}) {
  return (
    <>
      <FieldRow>
        <TextField
          label="O desde casa"
          unit="min"
          name={`O desde casa (min) para ${x.title.slice(0, 40)}`}
          type="text"
          inputMode="decimal"
          value={x.minutes}
          onKeyDown={x.onEnter}
          invalid={x.bad}
          describedBy={x.helpId}
          onChange={(e) => {
            x.setMinutes(e.target.value);
          }}
        />
        <button type="button" className="btn small" disabled={!x.canUse} onClick={x.use}>
          Usar
        </button>
      </FieldRow>
      <p
        className={x.bad ? "meta problem" : "meta"}
        id={x.helpId}
        role={x.bad ? "alert" : undefined}
      >
        {x.bad
          ? "Poné minutos de 0 a 1440, solo cifras (12,5 se guarda como 13)."
          : (x.hint ?? "Minutos de 0 a 1440; con coma o punto se redondea.")}
      </p>
    </>
  );
}

function nameField(x: {
  name: string;
  setName: (v: string) => void;
  onEnter: (e: React.KeyboardEvent) => void;
  invalid: boolean;
  errorId: string;
}) {
  return (
    <TextField
      label="Nombre del lugar"
      // Ticking «Guardar como lugar» goes straight to typing the name.
      inputRef={(el) => el?.focus()}
      value={x.name}
      onChange={(e) => {
        x.setName(e.target.value);
      }}
      onKeyDown={x.onEnter}
      invalid={x.invalid}
      errorId={x.errorId}
      placeholder="Casa de Clara"
    />
  );
}

const enterRuns = (run: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  run();
};

/** The name of a new place, and why it cannot be that one. */
function newPlaceFields(
  field: Parameters<typeof nameField>[0],
  x: { save: boolean; takenBy: Place | undefined },
  useSame: () => void,
) {
  return (
    <>
      {x.save && nameField(field)}
      {field.invalid && (
        <p className="meta problem" id={field.errorId} role="alert">
          {takenText(x.takenBy)}
        </p>
      )}
      {x.takenBy && samePlaceButton(x.takenBy, useSame)}
    </>
  );
}

const takenText = (takenBy: Place | undefined) =>
  takenBy
    ? `Ya tenés «${takenBy.name}». Si es el mismo lugar, sumá esta dirección a ese.`
    : "Poné un nombre para el lugar.";

const samePlaceButton = (place: Place, onClick: () => void) => (
  <button type="button" className="btn small" onClick={onClick}>
    Es «{clipName(place.name, 24)}»
  </button>
);

/** Why the address is not located yet: only a guess was found, or nothing at all. */
function failedNote(guessed: boolean): string {
  return guessed ? " · no la encontré exacta" : " · no encontré esa dirección";
}

/** What the minutes already in the field are: worked out from home, or a guess. */
function prefillHint(computed: number | undefined, basis: string | undefined): string | null {
  if (computed !== undefined)
    return `Calculé ${String(computed)} min desde casa. Dejalos o cambialos, y tocá «Usar».`;
  if (basis) return `Sugerido: lo que tardás hasta «${basis}». Revisalo y tocá «Usar».`;
  return null;
}

/**
 * Where an event happens, when its address could not be timed or was timed by itself
 * (a «Dirección nueva»): a saved place (found by typing), the minutes from home (the ones
 * worked out, or typed here; optionally saved as a new place), or no trip.
 */
export function WhereCard({
  item,
  later,
}: {
  item: ReturnType<typeof useStore>["unlocated"][number];
  /** Not timed yet only for lack of connection: it will be, unless answered here. */
  later?: boolean;
}) {
  const { data } = useStore();
  const undoable = useUndoable();
  const toast = useToast();
  /** What the event says becomes an alias of `place`, if it has room for one more. */
  const locate = (place: Place, message: string) => {
    if (!aliasRoom(place, item.text)) {
      toast.show(noAliasRoom(place));
      return;
    }
    undoable(message, { type: "locate", text: item.text, placeId: place.id }, [
      ...PLAN_KEYS,
      "spots",
      "places",
    ]);
  };
  const tz = data.settings.timezone;
  const { failed, computed, suggestion } = knownMinutes(data, item.event.location);
  const [typedText, setMinutes] = useState<string | null>(null);
  const prefill = computed ?? suggestion?.suggested;
  const minutes = typedText ?? (prefill === undefined ? "" : String(prefill));
  const hint = typedText === null ? prefillHint(computed, suggestion?.basis) : null;
  // An id without spaces: «Instituto Anglo» would split aria-describedby in two.
  const helpId = useId();
  const [save, setSave] = useState(false);
  const [name, setName] = useState("");
  const { typed, valid, takenBy, taken, blank, nameMissing } = checkTyped(data, minutes, {
    save,
    name,
  });
  const takenId = `${helpId}-taken`;
  const canUse = valid && !(blank || taken);
  const use = () => {
    if (!canUse) return;
    const { message, action } = minutesAnswer(item, { typed, save, name, computed });
    undoable(message, action, [...PLAN_KEYS, "spots", "places", "travelTimes"]);
  };
  const onEnter = enterRuns(use);
  return (
    <div className="card">
      <div className="title">{item.event.title}</div>
      {whereLine(tz, item, { failed, suggested: suggestion !== undefined, later })}
      <PlaceSearch
        label={`Lugar de ${item.event.title}`}
        onPick={(place) => {
          locate(place, `«${clipName(item.event.title)}» es en ${place.name}`);
        }}
      />
      {minutesRow({
        title: item.event.title,
        minutes,
        setMinutes,
        bad: minutes.trim() !== "" && !valid,
        helpId,
        hint,
        onEnter,
        canUse,
        use,
      })}
      <label className="check">
        <input
          type="checkbox"
          checked={save}
          aria-label={`Guardar como lugar la dirección de ${item.event.title.slice(0, 40)}`}
          onChange={(e) => {
            setSave(e.target.checked);
          }}
        />
        <span>Guardar como lugar</span>
      </label>
      {newPlaceFields(
        { name, setName, onEnter, invalid: taken || nameMissing, errorId: takenId },
        { save, takenBy },
        () => {
          if (takenBy) locate(takenBy, `Dirección sumada a «${takenBy.name}»`);
        },
      )}
      <button
        type="button"
        className="btn small"
        onClick={() => {
          undoable(
            "Sin traslado para este evento",
            { type: "locate", text: item.text, placeId: null },
            [...PLAN_KEYS, "noTravel", "spots"],
          );
        }}
      >
        No hace falta traslado
      </button>
    </div>
  );
}
