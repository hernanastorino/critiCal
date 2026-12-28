import { type Dispatch, useId, useState } from "react";
import { isBlank, NAME_MAX } from "../limits.js";
import type { Place, Spot } from "../model.js";
import { aliasRoom, keepableEvents, nameTaken, noAliasRoom, placeNamed } from "../places.js";
import { useStore } from "../store.js";
import { MinutesInput } from "./MinutesInput.js";
import { PlaceSearch } from "./PlaceSearch.js";
import { refocus, short } from "./placeText.js";
import { useToast } from "./Toast.js";
import { FieldRow, TextField } from "./ui/field.js";

type Toast = ReturnType<typeof useToast>;
type Data = ReturnType<typeof useStore>["data"];
interface Store {
  data: Data;
  dispatch: ReturnType<typeof useStore>["dispatch"];
  toast: Toast;
}

/** The minutes each event of this address has today, to put them back. */
const travelOfSpot = (data: Data, key: string) =>
  Object.fromEntries(Object.entries(data.eventTravel ?? {}).filter(([, t]) => t.key === key));

/** «Eliminar lugar»: the address goes, its minutes stay on the events. */
function dropAddress(spot: Spot, { data, dispatch, toast }: Store) {
  const eventIds = keepableEvents(data, spot.key);
  const before = Object.fromEntries(eventIds.map((id) => [id, data.eventTravel?.[id]]));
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
}

function forget(spot: Spot, { data, dispatch, toast }: Store) {
  const before = travelOfSpot(data, spot.key);
  dispatch({ type: "forgetSpot", key: spot.key });
  toast.show(`${short(spot.text)} olvidada · sus eventos quedan sin traslado`, {
    undo: () => {
      dispatch({ type: "restoreSpot", spot, before });
    },
  });
  refocus("spots");
}

/** What can be done with an event address, when nothing is being asked about it. */
function spotButtons(
  spot: Spot,
  keepable: boolean,
  setMode: (m: "naming" | "picking") => void,
  store: Store,
) {
  return (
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
      {(store.data.places ?? []).some((p) => !p.isHome) && (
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
            dropAddress(spot, store);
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
          forget(spot, store);
        }}
      >
        Olvidar
      </button>
    </div>
  );
}

/** An event address in use: its minutes from home, saving it as a place, or forgetting it. */
export function SpotRow({ spot }: { spot: Spot }) {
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
    const before = travelOfSpot(data, spot.key);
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
      {mode === null && spotButtons(spot, keepable, setMode, { data, dispatch, toast })}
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
