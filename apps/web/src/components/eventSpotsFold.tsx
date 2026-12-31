import { dayDate } from "../format.js";
import type { AppEvent } from "../model.js";
import type { useStore } from "../store.js";
import { MinutesInput } from "./MinutesInput.js";
import { refocus, short } from "./placeText.js";
import { SpotRow } from "./SpotRow.js";
import type { useToast } from "./Toast.js";

interface Store {
  data: ReturnType<typeof useStore>["data"];
  dispatch: ReturnType<typeof useStore>["dispatch"];
  toast: ReturnType<typeof useToast>;
}

interface Kept {
  event: AppEvent;
  minutes: number;
}
interface Skipped {
  key: string;
  text: string;
}

function keptRow({ event, minutes }: Kept, { data, dispatch, toast }: Store) {
  const day = dayDate(data.settings.timezone, event.start);
  const set = (m: number | null) => {
    dispatch({ type: "eventTravelMinutes", eventId: event.id, minutes: m });
  };
  return (
    <div key={event.id} className="check" style={{ flexWrap: "wrap" }}>
      <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        {event.title}
        <span className="meta flush nowrap"> · {day}</span>
      </span>
      <MinutesInput
        label={`Minutos desde casa para ${short(event.title)}, ${day}`}
        value={minutes}
        onCommit={(m) => {
          set(m);
        }}
        onClear={() => {
          set(null);
        }}
      />
      <button
        type="button"
        className="btn small"
        aria-label={`Olvidar el traslado de ${short(event.title)}, ${day}`}
        onClick={() => {
          const before = data.eventTravel?.[event.id];
          set(null);
          toast.show(`Traslado de ${short(event.title)} olvidado`, {
            undo: () => {
              if (before) set(before.minutes);
            },
          });
        }}
      >
        Olvidar
      </button>
    </div>
  );
}

function skippedRow({ key, text }: Skipped, { dispatch, toast }: Store) {
  return (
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
  );
}

/** «Direcciones de eventos»: the ones in use, the kept minutes and the ones without travel. */
export function eventSpotsFold(kept: Kept[], skipped: Skipped[], store: Store) {
  const spots = store.data.spots ?? [];
  const total = spots.length + kept.length + skipped.length;
  return (
    total > 0 && (
      // Closed unless asked for: an address that already has its minutes needs nothing.
      <details className="fold">
        <summary>
          Direcciones de eventos <span className="meta">{total}</span>
        </summary>
        {spots.length > 0 && (
          <>
            <p className="meta" id="spots" tabIndex={-1}>
              Se usan para el traslado. Guardá solo las que repitas.
            </p>
            {spots.map((spot) => (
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
            {kept.map((k) => keptRow(k, store))}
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
            {skipped.map((k) => skippedRow(k, store))}
          </>
        )}
      </details>
    )
  );
}
