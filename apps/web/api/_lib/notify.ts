// Which push notifications are due right now. Pure: the cron passes what it read.
import { localParts } from "../../src/engine.js";
import { NOTIFY_DEFAULTS, type NotificationPrefs, type Proposal } from "../../src/model.js";

const MINUTE = 60_000;

export interface Note {
  /** Sent once per user and key. */
  key: string;
  title: string;
  body: string;
  url: string;
}

export interface CriticalBlock {
  id: string;
  start: number;
  title: string;
}

/** A warning for each critical block about to start. */
function criticalNotes(
  critical: readonly CriticalBlock[],
  now: number,
  leadMinutes: number,
): Note[] {
  return critical.flatMap((b) => {
    const minutes = Math.round((b.start - now) / MINUTE);
    if (b.start <= now || minutes > leadMinutes) return [];
    return [
      {
        key: `critical:${b.id}`,
        title: `🔴 En ${minutes} min: ${b.title}`,
        body: "Bloque crítico: si lo salteás, no llegás al mínimo.",
        url: "/",
      },
    ];
  });
}

/** The weekly planning reminder, on Sunday from `sundayAt`. */
function sundayNotes(timeZone: string, now: number, sundayAt: number): Note[] {
  const { date, weekday, minuteOfDay: minutes } = localParts(timeZone, now);
  // A late cron still reminds the same evening, never the next day.
  if (weekday !== 0 || minutes < sundayAt || minutes >= sundayAt + 180) return [];
  return [
    {
      key: `sunday:${date}`,
      title: "Planificación semanal",
      body: "5 minutos para mirar la semana, los críticos y las decisiones.",
      url: "/?plan=week",
    },
  ];
}

export function dueNotes(input: {
  now: number;
  timeZone: string;
  prefs?: NotificationPrefs;
  critical: readonly CriticalBlock[];
  proposal?: Proposal;
}): Note[] {
  const prefs = { ...NOTIFY_DEFAULTS, ...input.prefs };
  const { now } = input;
  const notes: Note[] = prefs.critical ? criticalNotes(input.critical, now, prefs.leadMinutes) : [];
  if (prefs.proposals && input.proposal) {
    notes.push({
      key: `proposal:${[...input.proposal.conflicts].sort().join(",")}`,
      title: "Cambios para hoy",
      body: input.proposal.message,
      url: "/?tab=inbox",
    });
  }
  if (prefs.sunday) notes.push(...sundayNotes(input.timeZone, now, prefs.sundayAt));
  return notes;
}
