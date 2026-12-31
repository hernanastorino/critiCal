import { useSync } from "../Connected.js";
import { home } from "../places.js";
import type { SyncResult } from "../remote.js";
import { useStore } from "../store.js";
import { describe, healthy } from "./Calendars.js";
import { SettingsIcons as I } from "./icons.js";
import { Roy } from "./Roy.js";
import type { PageId } from "./settingsPages.js";

/** Errors «Reconectar Google» fixes; others are looked at in Calendarios. */
const reconnects = (r: SyncResult) =>
  r.reason === "invalid_grant" ||
  r.error === "no_refresh_token" ||
  r.error === "token_refresh_failed";

interface Notice {
  key: string;
  title: string;
  text: string;
  action: string;
  run: (from: HTMLElement) => void;
}

type Open = (id: PageId, from?: HTMLElement) => void;

const goTo = (onOpen: Open, id: PageId) => (from: HTMLElement) => {
  onOpen(id, from);
};

function googleNotice(sync: ReturnType<typeof useSync>, tz: string, onOpen: Open): Notice[] {
  const google = sync?.status.google;
  if (!sync || !google || healthy(google)) return [];
  return [
    {
      key: "google",
      title: "Google Calendar no se sincroniza",
      text: describe(google, tz),
      ...(reconnects(google)
        ? { action: "Reconectar Google", run: sync.reconnectGoogle }
        : { action: "Ver Calendarios", run: goTo(onOpen, "calendars") }),
    },
  ];
}

function icloudNotice(sync: ReturnType<typeof useSync>, tz: string, onOpen: Open): Notice[] {
  const icloud = sync?.status.icloud;
  if (!icloud || healthy(icloud)) return [];
  return [
    {
      key: "icloud",
      title: "iCloud no se sincroniza",
      text: describe(icloud, tz),
      action: "Ver Calendarios",
      run: goTo(onOpen, "calendars"),
    },
  ];
}

function homeNotice(data: ReturnType<typeof useStore>["data"], onOpen: Open): Notice[] {
  const house = home(data);
  if (!house) {
    return [
      {
        key: "home",
        title: "Falta tu casa",
        text: "Sin tu casa guardada no se calculan los traslados.",
        action: "Agregar casa",
        run: goTo(onOpen, "places"),
      },
    ];
  }
  // A home without an address is no start for any trip either.
  if (house.address?.trim() || house.lat !== undefined) return [];
  return [
    {
      key: "home",
      title: "Tu casa no tiene dirección",
      text: "Sin la dirección de tu casa no se calculan los traslados.",
      action: "Agregar dirección",
      run: goTo(onOpen, "places"),
    },
  ];
}

function noticeCard(n: Notice) {
  return (
    <div key={n.key} className={`notice ${n.key === "home" ? "warn" : "critical"}`}>
      {n.key !== "home" && (
        <div className="notice-mascot">
          <Roy anim="desarmado" size={132} maxWidth={190} />
        </div>
      )}
      <div className="notice-title">
        <I.warn />
        {n.title}
      </div>
      <p>{n.text}</p>
      <button
        type="button"
        className="btn small"
        onClick={(e) => {
          n.run(e.currentTarget);
        }}
      >
        {n.action}
      </button>
    </div>
  );
}

/** Only what asks for something: nothing shows while all is well. */
export function Notices({ onOpen }: { onOpen: Open }) {
  const sync = useSync();
  const { data } = useStore();
  const tz = data.settings.timezone;
  const notices = [
    ...googleNotice(sync, tz, onOpen),
    ...icloudNotice(sync, tz, onOpen),
    ...homeNotice(data, onOpen),
  ];
  if (notices.length === 0) return null;
  return (
    <section className="notices" aria-label="Avisos">
      {notices.map(noticeCard)}
    </section>
  );
}
