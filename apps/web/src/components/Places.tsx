import { useEffect, useState } from "react";
import { normalize } from "../calendars.js";
import { closeIdlePlace, dropDrafts, useDraft } from "../drafts.js";
import { newId, type Place, type PlanVersion } from "../model.js";
import { eventText, keptTravel } from "../places.js";
import { useStore } from "../store.js";
import { BusRoutesList } from "./BusRoutesList.js";
import { eventSpotsFold } from "./eventSpotsFold.js";
import { Marks } from "./icons.js";
import { PlaceForm } from "./PlaceForm.js";
import { label, placeAddress, refocus, refocusPlace, short } from "./placeText.js";
import { listedTrips, tripsFold, useComputeTravel } from "./placeTrips.js";
import { Section } from "./Section.js";
import { useToast } from "./Toast.js";
import { Actions } from "./ui/field.js";

export { MinutesInput } from "./MinutesInput.js";
export { placeAddress } from "./placeText.js";

const blank = (): Place => ({ id: newId(), name: "", aliases: [] });

function placeRow(p: Place, edit: (p: Place) => void) {
  const mode = p.travelMode === "bus" ? "Ómnibus" : "Auto";
  return (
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
          <span className="place-mode" role="img" aria-label={mode} title={mode}>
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
          edit(p);
        }}
      >
        Editar
      </button>
    </div>
  );
}

/** Saved places and the driving times between them. */
/** The place whose form is open, kept as a draft. */
function useEditedPlace(places: Place[], toast: ReturnType<typeof useToast>) {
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
  return { editing, setEditing, startEditing, stopEditing };
}

export function Places() {
  const { data, now, dispatch } = useStore();
  const places = data.places ?? [];
  // Once, before the form is read: one left untouched does not come back (as in Rutinas).
  useState(closeIdlePlace);
  const toast = useToast();
  const { editing, setEditing, startEditing, stopEditing } = useEditedPlace(places, toast);
  const kept = data.events.flatMap((event) => {
    const minutes = keptTravel(data, event);
    return minutes === undefined ? [] : [{ event, minutes }];
  });

  const trips = listedTrips(data, places, now);
  const travel = useComputeTravel(places, trips);
  /** Saves a place. There is one home only: the form never offers a second one. */
  const savePlace = (place: Place) => {
    dispatch({ type: "savePlace", place });
  };
  // Addresses and titles marked «sin traslado», as an event says them (if one still does).
  const skipped = (data.noTravel ?? []).map((key) => {
    const event = data.events.find((e) => normalize(eventText(e)) === key);
    return { key, text: event ? eventText(event) : key };
  });
  const onSave = (place: Place) => {
    savePlace(place);
    stopEditing();
    refocusPlace(place.id);
  };
  const remove = (p: Place) => {
    const times = (data.travelTimes ?? []).filter((t) => t.from === p.id || t.to === p.id);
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
            onSave={onSave}
            onDelete={() => {
              remove(p);
            }}
          />
        ) : (
          placeRow(p, startEditing)
        ),
      )}
      {editing && !places.some((p) => p.id === editing.id) ? (
        <PlaceForm
          key={editing.id}
          place={editing}
          onCancel={() => {
            stopEditing();
          }}
          onSave={onSave}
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

      {eventSpotsFold(kept, skipped, { data, dispatch, toast })}

      {places.length > 1 && tripsFold(places, trips, travel, { data, dispatch })}

      <BusRoutesList places={places} />
    </Section>
  );
}
