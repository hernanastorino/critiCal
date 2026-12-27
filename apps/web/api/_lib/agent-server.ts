// What an assistant asks that needs more than the data in hand: calendars, addresses, buses.
import { AgentError, type Args } from "../../src/agent.js";
import { eventOf } from "../../src/agentEdit.js";
import { oneOf } from "../../src/agentTime.js";
import type { ServerTool } from "../../src/agentTools.js";
import {
  placeMode,
  planRequestFor,
  stepsOf,
  summaryOf,
  tripOf,
  unlocatedEnd,
  type Way,
  wayMinutes,
} from "../../src/busTrip.js";
import { visibleEvents } from "../../src/calendars.js";
import type { AppData, TravelMode } from "../../src/model.js";
import { missingPairs, type SpotResult, unlocated } from "../../src/places.js";
import { reducer } from "../../src/store.js";
import type { PlanResponse } from "../../src/transit.js";
import { planFor } from "../transit.js";
import { MAX_PAIRS, travelFor } from "../travel.js";
import { serverSync } from "./replan.js";
import { finishSync } from "./report.js";
import type { Caller, Env } from "./server.js";

/** What the tool says, and the data it leaves when it changed something. */
export interface Outcome {
  said: object;
  data?: AppData;
}

/** Syncs asked one after the other share one, as the bursts of Google's webhook do. */
const GAP = "20 seconds";
/** Addresses timed per call: the geocoder takes one per second and may need several tries. */
const SPOTS = 2;

async function sync(env: Env, caller: Caller, now: number): Promise<Outcome> {
  const { data: claimed, error } = await caller.admin.rpc("claim_sync", {
    p_user: caller.uid,
    p_gap: GAP,
  });
  if (error) throw error;
  if (!claimed)
    return { said: { ok: true, nota: "Ya hay una sincronización reciente o en curso." } };
  try {
    const r = await serverSync(env, caller.uid, now);
    return { said: { ok: true, google: !!r.google, icloud: !!r.icloud } };
  } finally {
    await finishSync(env, caller.admin, caller.uid, "mcp");
  }
}

const FAILED = new Map([
  ["busy", "Ya se están calculando traslados: probá en unos segundos."],
  ["rate_limited", "Demasiados pedidos: probá en un minuto."],
  ["no_home", "Falta decir cuál lugar es tu casa."],
  ["home_not_located", "No encontré la dirección de tu casa."],
  ["out_of_area", "Ese viaje queda fuera de la zona de los ómnibus."],
  ["no_stops_near", "No hay paradas cerca."],
  ["feed_unavailable", "Los horarios de los ómnibus no están disponibles ahora."],
]);
const reason = (error: unknown) =>
  FAILED.get(String(error)) ?? "No se pudo calcular ahora: probá más tarde.";

interface Travel {
  ok?: boolean;
  error?: string;
  pairs?: number;
  ungeocoded?: string[];
  noAddress?: string[];
  unroutable?: { from: string; to: string }[];
  spots?: SpotResult[];
}

async function travel(env: Env, caller: Caller, data: AppData, now: number): Promise<Outcome> {
  if (!env.orsKey) throw new AgentError("El cálculo de traslados no está configurado.");
  const ask = async (body: object) => {
    const r = (await (await travelFor(caller, env, body)).json()) as Travel;
    if (!r.ok) throw new AgentError(reason(r.error));
    return r;
  };
  const name = (id: string) => data.places?.find((p) => p.id === id)?.name ?? id;
  const pairs = missingPairs(data, now).slice(0, MAX_PAIRS);
  const places = pairs.length ? await ask({ pairs }) : undefined;
  const waiting = unlocated(data, visibleEvents(data), now).filter((u) => u.lookup);
  const batch = waiting.slice(0, SPOTS);
  const spots = batch.length
    ? (
        await ask({
          spots: batch.map((u) =>
            u.event.pin ? { text: u.text, lat: u.event.pin.lat, lon: u.event.pin.lon } : u.text,
          ),
        })
      ).spots
    : undefined;
  return {
    said: {
      ok: true,
      viajes_calculados: places?.pairs ?? 0,
      lugares_sin_encontrar: (places?.ungeocoded ?? []).map(name),
      lugares_sin_direccion: (places?.noAddress ?? []).map(name),
      sin_ruta: (places?.unroutable ?? []).map((p) => `${name(p.from)} a ${name(p.to)}`),
      direcciones: spots ?? [],
      direcciones_pendientes: waiting.length - batch.length,
    },
    ...(spots?.length && { data: reducer(data, { type: "spots", results: spots, now }) }),
  };
}

const WAYS = ["ida", "vuelta"] as const;
const AREA = "Ese viaje queda fuera de la zona de los ómnibus.";
const ENDS = new Map([
  ["from", "Tu casa no está ubicada: revisá su dirección."],
  ["to", "Ese lugar no está ubicado: revisá su dirección."],
]);

/** The trip to an event as a bus question, or why it cannot be asked. */
function tripAsked(data: AppData, args: Args) {
  const event = eventOf(data, args.evento);
  const trip = tripOf(data, event);
  if (!trip) throw new AgentError("Ese evento no es en un lugar guardado distinto de tu casa.");
  const way: Way = oneOf(args.sentido ?? "ida", "sentido", WAYS) === "ida" ? "there" : "back";
  const wrong = unlocatedEnd(trip);
  const request = wrong ? null : planRequestFor(trip, event, data.settings.timezone, way);
  if (!request) throw new AgentError(ENDS.get(String(wrong)) ?? AREA);
  return { event, trip, way, request };
}

const modeText = (mode: TravelMode) => (mode === "bus" ? "omnibus" : "auto");

async function bus(env: Env, caller: Caller, data: AppData, args: Args, now: number) {
  const { event, trip, way, request } = tripAsked(data, args);
  const r = (await (await planFor(caller, env, request, now)).json()) as PlanResponse;
  if (!r.ok) throw new AgentError(reason(r.error));
  const done: Outcome = {
    said: {
      ok: true,
      evento: event.title,
      lugar: trip.place.name,
      va_en: modeText(trip.mode),
      habitual: modeText(placeMode(trip.place)),
      opciones: r.options.map((o) => ({
        resumen: summaryOf(o),
        pasos: stepsOf(o).map((s) => s.text),
        horario_teorico: o.theoretical,
      })),
      caminando_minutos: r.walkOnly?.minutes ?? null,
      fuente: r.attribution,
    },
  };
  const best = r.options.at(0);
  // The plan only counts the bus for who goes by bus, as the app does.
  if (!best || trip.mode !== "bus") return done;
  const minutes = wayMinutes(best, way, request);
  const step = { type: "tripMinutes" as const, eventId: event.id, minutes, way };
  return { ...done, data: reducer(data, { ...step, start: event.start, now }) };
}

export function serve(
  tool: ServerTool,
  env: Env,
  caller: Caller,
  data: AppData,
  args: Args,
  now: number,
): Promise<Outcome> {
  if (tool === "sync") return sync(env, caller, now);
  return tool === "travel" ? travel(env, caller, data, now) : bus(env, caller, data, args, now);
}
