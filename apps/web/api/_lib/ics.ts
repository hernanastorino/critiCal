// Minimal iCalendar (RFC 5545) reader for the VEVENTs CalDAV returns. No imports,
// so both Deno and Vitest can load it.

export interface IcsEvent {
  uid: string;
  recurrenceId?: string;
  summary: string;
  location?: string;
  /** The map pin Apple Calendar keeps for a place picked from Maps (X-APPLE-STRUCTURED-LOCATION). */
  pin?: { lat: number; lon: number };
  start: number;
  end: number;
  allDay: boolean;
  busy: boolean;
  cancelled: boolean;
  tentative: boolean;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Joins folded lines (RFC 5545 §3.1). */
function unfold(text: string): string[] {
  return text
    .replace(/\r\n[ \t]/g, "")
    .replace(/\n[ \t]/g, "")
    .split(/\r?\n/);
}

/** Index of the first `sep` outside double quotes (parameter values may quote `:` and `;`). */
function unquotedIndex(text: string, sep: string, from = 0): number {
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '"') quoted = !quoted;
    else if (c === sep && !quoted) return i;
  }
  return -1;
}

/** Splits on `sep` outside double quotes. */
function unquotedSplit(text: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let i = unquotedIndex(text, sep);
  while (i >= 0) {
    parts.push(text.slice(start, i));
    start = i + 1;
    i = unquotedIndex(text, sep, start);
  }
  parts.push(text.slice(start));
  return parts;
}

function parseLine(line: string): Prop | null {
  const colon = unquotedIndex(line, ":");
  if (colon < 0) return null;
  const [name, ...rawParams] = unquotedSplit(line.slice(0, colon), ";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const [k, v] = p.split("=");
    if (k && v !== undefined) params[k.toUpperCase()] = v.replace(/^"|"$/g, "");
  }
  return { name: (name ?? "").toUpperCase(), params, value: line.slice(colon + 1) };
}

/** A number written in a `geo:` value; NaN when there is none. */
const coordinate = (text: string | undefined) => (text?.trim() ? Number(text) : Number.NaN);
const inRange = (n: number, max: number) => Number.isFinite(n) && Math.abs(n) <= max;

/** A `geo:lat,lon` value (RFC 5870) as coordinates, or undefined when it is not one. */
export function geoPin(value: string | undefined): { lat: number; lon: number } | undefined {
  const v = (value ?? "").trim();
  if (v.slice(0, 4).toLowerCase() !== "geo:") return undefined;
  // `geo:lat,lon[,alt][;params]`: only the first two numbers matter.
  const [latText, lonText] = (v.slice(4).split(";").at(0) ?? "").split(",");
  const lat = coordinate(latText);
  const lon = coordinate(lonText);
  if (!inRange(lat, 90) || !inRange(lon, 180) || (lat === 0 && lon === 0)) return undefined;
  return { lat, lon };
}

const unescapeText = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

/** Wall-clock time in `timeZone` → epoch ms. */
export function zoned(
  timeZone: string,
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
): number {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const offset = (t: number) => {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(t)))
      p[x.type] = x.value;
    const n = (k: string) => Number(p[k] ?? 0);
    return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - t;
  };
  const first = naive - offset(naive);
  return naive - offset(first);
}

/** DATE or DATE-TIME value → [epoch ms, isDate]. Floating times use `fallbackTz`. */
export function parseDate(prop: Prop, fallbackTz: string): [number, boolean] {
  const v = prop.value.trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d\d)(\d\d)(\d\d)(Z|)|)$/);
  if (!m) throw new Error(`bad date ${v}`);
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((x) => Number(x ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (m[4] === undefined || prop.params.VALUE === "DATE") {
    return [zoned(fallbackTz, y, mo, d, 0, 0, 0), true];
  }
  if (m[7]) return [Date.UTC(y, mo - 1, d, h, mi, s), false];
  return [zoned(prop.params.TZID ?? fallbackTz, y, mo, d, h, mi, s), false];
}

type Get = (name: string) => Prop | undefined;

/** When the event ends: DTEND, else DURATION, else a day (all-day) or nothing. */
function endOf(get: Get, start: number, allDay: boolean, fallbackTz: string): number {
  const dtend = get("DTEND");
  if (dtend) return parseDate(dtend, fallbackTz)[0];
  const duration = get("DURATION")?.value;
  if (duration) return start + parseDuration(duration);
  return start + (allDay ? 86_400_000 : 0);
}

const locationOf = (get: Get) => unescapeText(get("LOCATION")?.value ?? "") || undefined;

/** The event a VEVENT's properties describe, or null when it has no start. */
function toEvent(props: Prop[], fallbackTz: string): IcsEvent | null {
  const get: Get = (n) => props.find((p) => p.name === n);
  const dtstart = get("DTSTART");
  if (!dtstart) return null;
  const [start, allDay] = parseDate(dtstart, fallbackTz);
  const end = endOf(get, start, allDay, fallbackTz);
  const rid = get("RECURRENCE-ID");
  const status = get("STATUS")?.value;
  return {
    uid: get("UID")?.value ?? `${start}`,
    recurrenceId: rid ? String(parseDate(rid, fallbackTz)[0]) : undefined,
    summary: unescapeText(get("SUMMARY")?.value ?? ""),
    location: locationOf(get),
    pin: geoPin(get("X-APPLE-STRUCTURED-LOCATION")?.value),
    start,
    end,
    allDay,
    busy: get("TRANSP")?.value !== "TRANSPARENT",
    cancelled: status === "CANCELLED",
    tentative: status === "TENTATIVE",
  };
}

/** The property lines of each VEVENT, without those of the components nested in it. */
function* vevents(text: string): Generator<Prop[]> {
  let current: Prop[] | null = null;
  let depth = 0;
  for (const line of unfold(text)) {
    if (line === "BEGIN:VEVENT") {
      current = [];
      depth = 0;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("BEGIN:")) depth++;
    else if (line === "END:VEVENT") {
      yield current;
      current = null;
    } else if (line.startsWith("END:")) depth--;
    else if (depth === 0) {
      const p = parseLine(line);
      if (p) current.push(p);
    }
  }
}

/** Every VEVENT in an iCalendar document. */
export function parseIcs(text: string, fallbackTz: string): IcsEvent[] {
  const events: IcsEvent[] = [];
  for (const props of vevents(text)) {
    const event = toEvent(props, fallbackTz);
    if (event) events.push(event);
  }
  return events;
}

/** ISO 8601 duration (P1DT2H30M) → ms. */
export function parseDuration(v: string): number {
  const m = v.match(/^([+-])?P(?:(\d+)W|)(?:(\d+)D|)(?:T(?:(\d+)H|)(?:(\d+)M|)(?:(\d+)S|)|)$/);
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  const ms =
    ((+(w ?? 0) * 7 + +(d ?? 0)) * 86_400 + +(h ?? 0) * 3600 + +(mi ?? 0) * 60 + +(s ?? 0)) * 1000;
  return sign === "-" ? -ms : ms;
}
