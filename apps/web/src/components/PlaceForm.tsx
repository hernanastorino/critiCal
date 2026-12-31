import { type Dispatch, type RefObject, useEffect, useRef, useState } from "react";
import { useDraft } from "../drafts.js";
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
import type { Place, TravelMode } from "../model.js";
import { aliasTaken, nameTaken, sameName } from "../places.js";
import { useStore } from "../store.js";
import { ConfirmDiscard } from "./ConfirmDiscard.js";
import { short } from "./placeText.js";
import { useScreenEscape } from "./settingsHistory.js";
import { Actions, TextField } from "./ui/field.js";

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

function formOfPlace(place: Place) {
  return {
    name: place.name,
    address: place.address ?? "",
    aliases: place.aliases.join(", "),
    isHome: !!place.isHome,
    travelMode: (place.travelMode ?? "car") as TravelMode,
  };
}

type PlaceDraft = ReturnType<typeof formOfPlace>;

/** «casa, CASA, casa» is one alias, and its own name is not another way to call it. */
function aliasList(typed: string, name: string) {
  return typed
    .split(",")
    .map((a) => a.trim())
    .filter(
      (a, i, all) =>
        a && all.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i && !sameName(a, name),
    );
}

/** The place as saved from its form. */
function savedPlace(place: Place, form: PlaceDraft, makesHome: boolean): Place {
  const address = isBlank(form.address) ? "" : form.address.trim();
  return {
    ...place,
    name: stripInvisible(form.name),
    address: address || undefined,
    // A new address needs geocoding again.
    ...(address !== (place.address ?? "") ? { lat: undefined, lon: undefined } : {}),
    aliases: aliasList(form.aliases, form.name),
    isHome: makesHome || undefined,
    travelMode: form.travelMode === "bus" ? "bus" : undefined,
  };
}

interface Input {
  id: string;
  value: string;
  problem: string | undefined;
  ref: RefObject<HTMLInputElement | null>;
  set: (v: string) => void;
}

function nameInput(v: Input) {
  return (
    <>
      <TextField
        label="Nombre"
        inputRef={v.ref}
        value={v.value}
        maxLength={NAME_MAX}
        onChange={(e) => {
          v.set(e.target.value);
        }}
        placeholder="Facu"
        invalid={!!v.problem}
        errorId={`taken-${v.id}`}
      />
      <FieldProblem id={`taken-${v.id}`} text={v.problem} />
    </>
  );
}

function addressInput(v: Input & { needed: boolean }) {
  return (
    <>
      <TextField
        label="Dirección"
        help="Para calcular los tiempos de viaje."
        inputRef={v.ref}
        value={v.value}
        maxLength={ADDRESS_MAX}
        onChange={(e) => {
          v.set(e.target.value);
        }}
        placeholder="Julio Herrera y Reissig 565, Montevideo"
        describedBy={v.needed ? `address-${v.id}` : undefined}
        invalid={!!v.problem}
        errorId={`long-address-${v.id}`}
      />
      <FieldProblem id={`long-address-${v.id}`} text={v.problem} />
      {v.needed && (
        <p className="meta problem" id={`address-${v.id}`}>
          Sin dirección no se puede calcular el viaje en ómnibus: poné la dirección de este lugar.
        </p>
      )}
    </>
  );
}

function aliasInput(v: Input & { taken: string | undefined }) {
  return (
    <>
      <TextField
        label="Alias"
        help="Otros nombres del lugar en tus eventos, separados por coma."
        inputRef={v.ref}
        value={v.value}
        maxLength={ALIASES_FIELD_MAX}
        onChange={(e) => {
          v.set(e.target.value);
        }}
        placeholder="FING, Facultad"
        invalid={!!(v.taken ?? v.problem)}
        errorId={`alias-taken-${v.id}`}
        describedBy={v.problem ? `long-alias-${v.id}` : undefined}
      />
      <AliasTaken id={`alias-taken-${v.id}`} alias={v.taken} />
      <FieldProblem id={`long-alias-${v.id}`} text={v.problem} />
    </>
  );
}

function modeChoice(current: TravelMode, pick: (m: TravelMode) => void) {
  return (
    <fieldset className="field mode-set">
      <legend>Cómo llegar ahí (por defecto)</legend>
      <div className="day-chips">
        {(["car", "bus"] as const).map((m) => (
          <button
            key={m}
            type="button"
            className={`chip${current === m ? " on" : ""}`}
            aria-pressed={current === m}
            onClick={() => {
              pick(m);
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
  );
}

function homeChoice(other: Place | undefined, isHome: boolean, setIsHome: (v: boolean) => void) {
  if (other) {
    return (
      <p className="meta" role="note">
        Tu casa ya es {short(other.name)}: hay una sola. Para cambiarla, desmarcá «Mi casa» en ese
        lugar.
      </p>
    );
  }
  return (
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
  );
}

function formButtons(v: {
  blocked: boolean;
  saveFresh: Dispatch<unknown> & { busy: boolean };
  cancel: () => void;
  onDelete?: () => void;
}) {
  const { saveFresh } = v;
  return (
    <Actions>
      <div className="row">
        <button
          type="button"
          className="btn primary"
          aria-disabled={v.blocked ? true : undefined}
          aria-busy={saveFresh.busy || undefined}
          onClick={saveFresh}
        >
          {saveFresh.busy ? "Guardando…" : "Guardar"}
        </button>
        <button type="button" className="btn" onClick={v.cancel}>
          Cancelar
        </button>
      </div>
      {v.onDelete && (
        <button type="button" className="btn danger" onClick={v.onDelete}>
          Borrar lugar
        </button>
      )}
    </Actions>
  );
}

export function PlaceForm({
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
  const fresh = () => formOfPlace(place);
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
    onSave(savedPlace(place, form, makesHome));
  };
  const saveFresh = useFreshSave(restored, submit, existed);
  return (
    <div className="card">
      {nameInput({ id: place.id, value: name, problem: said.name, ref: nameField, set: setName })}
      {addressInput({
        id: place.id,
        value: address,
        problem: said.address,
        ref: addressField,
        set: setAddress,
        needed: noAddress,
      })}
      {aliasInput({
        id: place.id,
        value: aliases,
        problem: said.aliases,
        ref: aliasField,
        set: setAliases,
        taken: aliasDup,
      })}
      {modeChoice(travelMode, (m) => {
        setForm({ ...form, travelMode: m });
      })}
      {homeChoice(otherHome, isHome, setIsHome)}
      {/* Always there (empty until something changes), so the fields do not jump while typing. */}
      <p className="meta unsaved-note">{dirty ? "Cambios sin guardar" : ""}</p>
      {formButtons({ blocked, saveFresh, cancel, onDelete })}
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
