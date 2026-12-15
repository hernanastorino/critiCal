// Photon (komoot's free OpenStreetMap search): finds a place by its name, nearest to home
// first, for a calendar location that names a venue or a restaurant instead of an address.
import { providerError, providerJson } from "./provider.js";

const PHOTON = "https://photon.komoot.io/api/";
const AGENT = "critiCal/1.0 (+https://critical-cal.vercel.app)";

/** A place farther than this from home is a namesake somewhere else, not the event's. */
export const MAX_KM = 100;
/** What counts as a precise place: a building, a venue or a street, never a town or region. */
const PRECISE = new Set(["house", "street", "other"]);

interface LatLon {
  lat: number;
  lon: number;
}

interface Feature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    type?: string;
  };
}

/** Kilometres between two points (haversine). */
export function km(a: LatLon, b: LatLon): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 12_742 * Math.asin(Math.sqrt(h));
}

/** The name to search for: the venue's line, or the part before the first comma. */
export function placeName(text: string): string {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return (line.split(",").at(0) ?? "").trim();
}

/** How the inbox names what it found: «Sala Camacuá, Camacuá 575, Montevideo». */
export function describePlace(p: NonNullable<Feature["properties"]>): string {
  const street = [p.street, p.housenumber].filter(Boolean).join(" ");
  const parts = [p.name, street, p.city].filter((x): x is string => !!x?.trim());
  return [...new Set(parts)].join(", ");
}

function precisePlace(f: Feature, home: LatLon): { at: LatLon; basis: string } | null {
  const [lon, lat] = f.geometry?.coordinates ?? [];
  const p = f.properties;
  if (lat === undefined || lon === undefined || !p || !PRECISE.has(p.type ?? "")) return null;
  const at = { lat, lon };
  const basis = describePlace(p);
  return basis && km(home, at) <= MAX_KM ? { at, basis } : null;
}

/** The place a calendar location names, near home; null when nothing close fits. */
export async function findPlace(
  text: string,
  home: LatLon,
): Promise<{ at: LatLon; basis: string } | null> {
  const name = placeName(text);
  if (name.length < 3) return null;
  const q = new URLSearchParams({
    q: name,
    lat: String(home.lat),
    lon: String(home.lon),
    limit: "5",
  });
  const res = await fetch(`${PHOTON}?${q.toString()}`, {
    headers: { "User-Agent": AGENT },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw providerError("photon", res);
  const { features } = await providerJson<{ features?: Feature[] }>("photon", res);
  for (const f of features ?? []) {
    const hit = precisePlace(f, home);
    if (hit) return hit;
  }
  return null;
}
