// The providers of the stand-in world (see kitF.ts): Google Calendar, iCloud (CalDAV), Sentry.
import {
  type Call,
  type DavCalendar,
  type GoogleEvent,
  type Row,
  step,
  type World,
} from "./kitF.js";

export const DAV_HOME = "https://caldav.icloud.com/1/";
export const davUrl = (id: string) => `${DAV_HOME}${id}/`;

const gone = () => Response.json({ error: { code: 404 } }, { status: 404 });
const empty = () => new Response(null, { status: 204 });

function page<T>(w: World, all: T[], url: URL) {
  const from = Number(url.searchParams.get("pageToken") ?? 0);
  const to = from + w.google.pageSize;
  return Response.json({
    items: all.slice(from, to),
    ...(to < all.length ? { nextPageToken: String(to) } : {}),
  });
}

function calendarList(w: World, url: URL, method: string, id: string, body: Row) {
  if (method === "GET") return page(w, w.google.calendars, url);
  const cal = w.google.calendars.find((c) => c.id === id);
  if (cal) Object.assign(cal, body);
  return cal ? Response.json(cal) : gone();
}

function newCalendar(w: World, body: Row) {
  const cal = { id: `plan-new-${w.google.next++}`, summary: String(body.summary) };
  w.google.calendars.push(cal);
  w.google.events.set(cal.id, []);
  return Response.json(cal);
}

function dropCalendar(w: World, id: string) {
  const before = w.google.calendars.length;
  w.google.calendars = w.google.calendars.filter((c) => c.id !== id);
  w.google.events.delete(id);
  return before > w.google.calendars.length ? empty() : gone();
}

interface EventPath {
  url: URL;
  method: string;
  calendar: string;
  event?: string;
  body: Row;
}

function events(w: World, { url, method, calendar, event, body }: EventPath) {
  const list = w.google.events.get(calendar);
  if (!list) return gone();
  if (event === "watch") {
    return Response.json({ id: body.id, resourceId: "res", expiration: "0" });
  }
  if (!event && method === "GET") {
    const [min, max] = ["timeMin", "timeMax"].map((k) => Date.parse(url.searchParams.get(k) ?? ""));
    const inRange = (e: GoogleEvent) =>
      Date.parse(e.end.dateTime) > (min ?? 0) && Date.parse(e.start.dateTime) < (max ?? 0);
    return page(w, list.filter(inRange), url);
  }
  if (!event) {
    const made = { ...body, id: `ev-new-${w.google.next++}` } as GoogleEvent;
    list.push(made);
    return Response.json(made);
  }
  return oneEvent(w, { url, method, calendar, event, body });
}

function oneEvent(w: World, { method, calendar, event, body }: EventPath) {
  const list = w.google.events.get(calendar) ?? [];
  const found = list.find((e) => e.id === event);
  if (!found) return gone();
  if (method === "DELETE") {
    w.google.events.set(
      calendar,
      list.filter((e) => e !== found),
    );
    return empty();
  }
  Object.assign(found, body);
  return Response.json(found);
}

function googleApi(w: World, url: URL, method: string, body: Row): Response {
  const path = url.pathname.replace("/calendar/v3/", "").split("/").map(decodeURIComponent);
  const [root, second, third, fourth] = path;
  if (root === "users") return calendarList(w, url, method, path.at(3) ?? "", body);
  if (root === "channels") return empty();
  if (!second) return newCalendar(w, body);
  if (!third) return dropCalendar(w, second);
  return events(w, { url, method, calendar: second, event: fourth, body });
}

export const multistatus = (inner: string, closed = true) =>
  new Response(`<d:multistatus xmlns:d="DAV:">${inner}${closed ? "</d:multistatus>" : "<d:resp"}`, {
    status: 207,
  });

const propstat = (prop: string, status = "200 OK") =>
  `<d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat>`;
export const davResponse = (href: string, prop: string, status?: string) =>
  `<d:response><d:href>${href}</d:href>${propstat(prop, status)}</d:response>`;

const stamp = (t: number) =>
  new Date(t)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

function vevent(e: DavCalendar["events"][number]) {
  const lines = [
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    `SUMMARY:${e.title ?? e.uid}`,
    `DTSTART:${stamp(e.start)}`,
    `DTEND:${stamp(e.end)}`,
    ...(e.location ? [`LOCATION:${e.location}`] : []),
    ...(e.pin ? [`X-APPLE-STRUCTURED-LOCATION;VALUE=URI:${e.pin}`] : []),
    "END:VEVENT",
  ];
  return `<d:response><d:href>/x.ics</d:href>${propstat(`<d:calendar-data><![CDATA[${lines.join("\r\n")}]]></d:calendar-data>`)}</d:response>`;
}

function davListing(w: World) {
  const home = davResponse("/1/", "<d:resourcetype><d:collection/></d:resourcetype>");
  const each = w.dav.calendars.map((c) =>
    davResponse(
      `/1/${c.id}/`,
      `<d:displayname>${c.name}</d:displayname><d:resourcetype><calendar/></d:resourcetype><d:calendar-color>${c.color ?? ""}</d:calendar-color>`,
      c.unlisted ? "500 Internal Server Error" : "200 OK",
    ),
  );
  return multistatus(home + each.join(""), !w.dav.cut);
}

function davApi(w: World, url: URL, method: string): Response {
  if (url.pathname === "/") {
    return multistatus(
      davResponse("/", "<d:current-user-principal><d:href>/p/</d:href></d:current-user-principal>"),
    );
  }
  if (url.pathname === "/p/") {
    return multistatus(
      davResponse("/p/", "<calendar-home-set><d:href>/1/</d:href></calendar-home-set>"),
    );
  }
  if (method === "PROPFIND") return davListing(w);
  const cal = w.dav.calendars.find((c) => davUrl(c.id) === url.href);
  if (!cal || cal.fails) return new Response("<html>oops</html>", { status: 500 });
  return multistatus(cal.events.map(vevent).join(""));
}

const bodyOf = (init: RequestInit): Row => {
  const text = typeof init.body === "string" ? init.body : "";
  return text.startsWith("{") ? (JSON.parse(text) as Row) : {};
};

function answer(w: World, url: URL, method: string, init: RequestInit): Response {
  if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "at" });
  if (url.hostname === "www.googleapis.com") return googleApi(w, url, method, bodyOf(init));
  return davApi(w, url, method);
}

export function fetchOf(current: () => World) {
  return async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const w = current();
    const url = new URL(String(input));
    await null;
    if (url.hostname.endsWith("sentry.test")) {
      const event = JSON.parse(String(init.body).split("\n").at(2) ?? "{}");
      w.reports.push(String(event.exception.values[0].value));
      return new Response("{}");
    }
    const method = init.method ?? "GET";
    const reads = method === "GET" || method === "PROPFIND" || method === "REPORT";
    const writes = !reads && !url.pathname.endsWith("/token");
    const call: Call = { kind: "net", op: method, target: url.pathname, writes };
    if (step(w, call)) return new Response("<html>522</html>", { status: 500 });
    return answer(w, url, method, init);
  };
}
