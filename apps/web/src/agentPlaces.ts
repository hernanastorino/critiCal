// The places and trips an assistant can change, as «Lugares» and the Bandeja do.
import { AgentError, type Args, given, minutes, run, type Step, shown, text } from "./agent.js";
import { eventOf } from "./agentEdit.js";
import { oneOf, yes } from "./agentTime.js";
import { ADDRESS_MAX, ALIASES_FIELD_MAX, BACKUP_TEXT_MAX, NAME_MAX } from "./limits.js";
import { type AppData, newId, type Place, type Spot } from "./model.js";
import { aliasTaken, eventText, nameTaken, sameName, spotKey } from "./places.js";

export const MODES = ["auto", "omnibus"] as const;
const modeOf = (v: unknown) => (oneOf(v, "como_voy", MODES) === "omnibus" ? "bus" : "car");

export function placeOf(data: AppData, ref: unknown): Place {
  const all = data.places ?? [];
  const found =
    all.find((p) => p.id === ref) ??
    all.find((p) => typeof ref === "string" && sameName(p.name, ref));
  if (found) return found;
  throw new AgentError(
    `No existe el lugar «${shown(ref)}». Los que hay: ${all.map((p) => p.name).join(", ") || "ninguno"}.`,
  );
}

function aliasesOf(data: AppData, args: Args, own?: string): string[] {
  const v = args.alias;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new AgentError("«alias» es una lista de textos.");
  const aliases = (v as string[]).map((a) => a.trim()).filter(Boolean);
  if (aliases.some((a) => a.length > BACKUP_TEXT_MAX || a.includes(",")))
    throw new AgentError("Cada alias va sin comas y es más corto.");
  if (aliases.join(", ").length > ALIASES_FIELD_MAX) throw new AgentError("Son demasiados alias.");
  const taken = aliasTaken(data.places ?? [], aliases.join(","), own);
  if (taken) throw new AgentError(`«${taken}» ya es el nombre o un alias de otro lugar.`);
  return aliases;
}

export function savePlace(data: AppData, args: Args, now: number): AppData {
  const was = given(args.id) ? placeOf(data, args.id) : undefined;
  const name = given(args.nombre) || !was ? text(args, "nombre", NAME_MAX) : was.name;
  if (nameTaken(data.places ?? [], name, was?.id))
    throw new AgentError(`Ya tenés un lugar que se llama «${name}».`);
  const address = given(args.direccion) ? text(args, "direccion", ADDRESS_MAX) : was?.address;
  const moved = address !== was?.address;
  const place: Place = {
    ...(was ?? { id: newId(), aliases: [] }),
    name,
    address,
    // Another address: its coordinates are looked up again.
    ...(moved && { lat: undefined, lon: undefined }),
    ...(given(args.alias) && { aliases: aliasesOf(data, args, was?.id) }),
    ...(given(args.es_casa) && { isHome: yes(args.es_casa, "es_casa") || undefined }),
    ...(given(args.como_voy) && {
      travelMode: modeOf(args.como_voy) === "bus" ? ("bus" as const) : undefined,
    }),
  };
  if (place.travelMode === "bus" && !place.address)
    throw new AgentError("Para ir en ómnibus hace falta la «direccion» del lugar.");
  return run(data, now, [{ type: "savePlace", place }]);
}

export function deletePlace(data: AppData, args: Args, now: number): AppData {
  return run(data, now, [{ type: "deletePlace", placeId: placeOf(data, args.lugar).id }]);
}

function spotOf(data: AppData, ref: unknown): Spot {
  const key = typeof ref === "string" ? spotKey(ref) : "";
  const spot = data.spots?.find((s) => s.key === key || s.key === ref);
  if (!spot) throw new AgentError(`No existe la dirección «${shown(ref)}».`);
  return spot;
}

const minutesOf = (a: Args) => minutes(a.minutos, "minutos", 0, 1440);

/** What an answer about where something is, or how long it takes, needs and does. */
const TRIPS = {
  minutos_entre_lugares: (data, a) => {
    const [from, to] = [placeOf(data, a.desde), placeOf(data, a.hasta)];
    if (from.id === to.id) throw new AgentError("«desde» y «hasta» son el mismo lugar.");
    return { type: "travelTime", from: from.id, to: to.id, minutes: minutesOf(a) };
  },
  olvidar_minutos_entre_lugares: (data, a) => ({
    type: "forgetTravelTime",
    from: placeOf(data, a.desde).id,
    to: placeOf(data, a.hasta).id,
  }),
  evento_es_en_lugar: (data, a) => ({
    type: "locate",
    text: eventText(eventOf(data, a.evento)),
    placeId: placeOf(data, a.lugar).id,
  }),
  evento_sin_traslado: (data, a) => ({
    type: "locate",
    text: eventText(eventOf(data, a.evento)),
    placeId: null,
  }),
  minutos_a_evento: (data, a) => ({
    type: "spotMinutes",
    text: eventText(eventOf(data, a.evento)),
    minutes: minutesOf(a),
  }),
  minutos_solo_este_evento: (data, a) => ({
    type: "eventTravelMinutes",
    eventId: eventOf(data, a.evento).id,
    minutes: given(a.minutos) ? minutesOf(a) : null,
  }),
  como_voy_a_evento: (data, a) => ({
    type: "tripMode",
    eventId: eventOf(data, a.evento).id,
    mode: given(a.como_voy) ? modeOf(a.como_voy) : null,
  }),
  volver_a_contar: (data, a) => {
    if (!data.noTravel?.some((t) => t === a.direccion))
      throw new AgentError("Eso no está marcado como sin traslado.");
    return { type: "countTravel", text: String(a.direccion) };
  },
  minutos_a_direccion: (data, a) => ({
    type: "spotMinutes",
    text: spotOf(data, a.direccion).text,
    minutes: minutesOf(a),
  }),
  direccion_a_lugar: (data, a) => {
    const spot = spotOf(data, a.direccion);
    const name = text(a, "nombre", NAME_MAX);
    if (nameTaken(data.places ?? [], name))
      throw new AgentError(`Ya tenés un lugar que se llama «${name}».`);
    return { type: "saveSpot", key: spot.key, name };
  },
  dejar_direccion: (data, a) => {
    const spot = spotOf(data, a.direccion);
    if (!spot.fresh) throw new AgentError("Esa dirección no espera respuesta.");
    return { type: "keepSpot", key: spot.key };
  },
  borrar_direccion_dejar_minutos: (data, a) => {
    const spot = spotOf(data, a.direccion);
    if (spot.minutes === undefined) throw new AgentError("Esa dirección no tiene minutos.");
    return { type: "dropSpotAddress", key: spot.key };
  },
  olvidar_direccion: (data, a) => ({ type: "forgetSpot", key: spotOf(data, a.direccion).key }),
} satisfies Record<string, (data: AppData, a: Args) => Step>;

export const TRIP_CHANGES = Object.keys(TRIPS) as (keyof typeof TRIPS)[];

export function changeTrip(data: AppData, args: Args, now: number): AppData {
  const step: (d: AppData, a: Args) => Step = TRIPS[oneOf(args.accion, "accion", TRIP_CHANGES)];
  return run(data, now, [step(data, args)]);
}
