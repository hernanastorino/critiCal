import type { Chunk } from "./data.js";
import type { Activity, DayOverride, MealKind, PlanBlock, Settings, ValidHours } from "./engine.js";
import type {
  AppData,
  AppTask,
  CalendarRole,
  CheckIn,
  EventTravel,
  Place,
  PlanVersion,
  Preferences,
  RemovedActivity,
  Spot,
  TravelMode,
} from "./model.js";
import type { SpotResult } from "./places.js";
import type { DistributiveOmit } from "./store.js";
import type { Snapshot } from "./storeSnapshot.js";

/**
 * What to do with a weekly silo, like a repeating calendar event: skip only
 * this week, pause until resumed, stop from today keeping past weeks, or erase
 * it with all its history.
 */
export type RecurrenceChange = "skipWeek" | "pause" | "resume" | "endFromToday" | "deleteAll";

export type Action =
  | { type: "refresh"; now: number }
  /** `settled`: `data` is already the result of `refresh` (a backup load), so it is not planned again. */
  | { type: "replace"; data: AppData; settled?: true; now: number }
  /** Rows of other weeks that arrive after the app opened (`progressive.ts`): added, nothing replanned. */
  | { type: "chunk"; chunk: Chunk; now: number }
  /** `id` lets the caller name the record it may take back (and keeps a repeat harmless). */
  | { type: "checkIn"; checkIn: Omit<CheckIn, "id" | "createdAt"> & { id?: string }; now: number }
  | { type: "saveTask"; task: AppTask; activity?: Activity; now: number }
  /**
   * Takes the newest check-in of a block back, e.g. on «Deshacer». The log only grows, so
   * it adds a record: the earlier answer again, or «retired» when there was none.
   */
  | {
      type: "undoCheckIn";
      id: string;
      now: number;
      /** The plan before the answer and right after it, to put the first one back. */
      plans?: { before: PlanBlock[]; after: PlanBlock[] };
    }
  /** `label`: what the ↶ calls it (default «cambiar el plan de hoy»). */
  | { type: "override"; override: DayOverride; label?: string; now: number }
  /**
   * One tap that changes several things: one entry in the ↶, named `label`, that takes
   * all of them back (SPEC §14).
   */
  | { type: "batch"; label: string; actions: DistributiveOmit<Action, "now">[]; now: number }
  | { type: "acceptProposal"; id: string; now: number }
  | { type: "rejectProposal"; id: string; now: number }
  | { type: "applyOption"; optionId: string; now: number; task?: AppTask }
  | { type: "relaxContext"; until: number; now: number }
  | { type: "calendarRole"; calendarId: string; role: CalendarRole; now: number }
  | { type: "review"; taskId: string; keep: boolean; now: number }
  | { type: "replanWeek"; now: number }
  | { type: "pin"; blockId: string; start: number; now: number }
  /** «Fijar acá» on a run of blocks: each one pinned where it is, one replan for all. */
  | { type: "pinAll"; blockIds: string[]; now: number }
  | { type: "unpin"; blockId: string; now: number }
  /** «Soltar todo» on a run of blocks: one replan for all of them. */
  | { type: "unpinAll"; blockIds: string[]; now: number }
  | { type: "recurrence"; taskId: string; change: RecurrenceChange; now: number }
  | {
      type: "logProgress";
      taskId: string;
      minutes: number;
      /** Take the «done» off these units (marked by mistake). */
      reopenUnitIds?: string[];
      /** Mark these existing units done. */
      unitIds?: string[];
      /** For tasks without units: split into this many topics, the first `topicsDone` done. */
      topics?: number;
      topicsDone?: number;
      now: number;
    }
  | { type: "undoDecision"; id: string; now: number }
  | { type: "resetDetected"; taskId?: string; now: number }
  /** Takes an archived task back (only its status: later edits to it stay). */
  | { type: "unarchive"; taskId: string; status: "active" | "done"; now: number }
  | { type: "settings"; settings: Settings; now: number }
  | { type: "preferences"; preferences: Preferences; now: number }
  | { type: "saveActivity"; activity: Activity; now: number }
  /** A materia (or routine) goes away with everything of it: silos, check-ins, blocks. */
  | { type: "deleteActivity"; activityId: string; now: number }
  /** A materia kept in the lists or sent to «Anteriores» by hand (SPEC §18, «Materias anteriores»). */
  | { type: "subjectShown"; activityId: string; shown: boolean; now: number }
  /** The materia a rutina came out of stays (SPEC §18, «Rutinas aparte»): the Bandeja stops asking. */
  | { type: "keepSplit"; routine: string; now: number }
  /** Takes back a `deleteActivity`: what it removed, as it was. */
  | { type: "restoreActivity"; removed: RemovedActivity; now: number }
  /**
   * Takes back an answer («Deshacer»): puts back only what the answer touched, entity by
   * entity, and leaves what was added or edited since.
   */
  | { type: "restoreState"; before: Snapshot; now: number; entries?: PlanVersion[] }
  /** Signing out: the history of «Deshacer» is emptied, so the next session starts without it. */
  | { type: "forgetHistory"; now: number }
  | { type: "savePlace"; place: Place; now: number }
  | { type: "deletePlace"; placeId: string; now: number }
  /** Takes back a `deletePlace`: its version of the undo history, else the place and its typed times. */
  | {
      type: "restorePlace";
      place: Place;
      times: NonNullable<AppData["travelTimes"]>;
      only?: PlanVersion;
      now: number;
    }
  | { type: "travelTime"; from: string; to: string; minutes: number; now: number }
  /** An event's place: adds what the event says as an alias, or marks it as no trip. */
  | { type: "locate"; text: string; placeId: string | null; now: number }
  /**
   * Driving times the server found for event addresses (null: not found or no route),
   * with minutes to a guess of where it is when not found as written (`suggested`).
   */
  | { type: "spots"; results: SpotResult[]; now: number }
  /** Minutes from home typed for an event, without saving a place. */
  | { type: "forgetTravelTime"; from: string; to: string; now: number }
  /** `label`: what the ↶ calls it (default «cambiar minutos de una dirección»). */
  | { type: "spotMinutes"; text: string; minutes: number; label?: string; now: number }
  /** Turns an event address into a saved place called `name`. */
  | { type: "saveSpot"; key: string; name: string; now: number }
  | { type: "forgetSpot"; key: string; now: number }
  /** A new address's minutes are fine as they are, without saving it as a place. */
  | { type: "keepSpot"; key: string; now: number }
  /** An address or title marked «sin traslado» counts its trip again. */
  | { type: "countTravel"; text: string; now: number }
  /**
   * That day only: a meal skipped («Hoy no»), moved to `start` (minutes since that
   * day's midnight), or back to automatic (neither).
   */
  | {
      type: "mealChoice";
      date: string;
      kind: MealKind;
      start?: number;
      skip?: boolean;
      /**
       * Eaten during the events at that time (minutes since that day's midnight of where it
       * was): hidden until no event is there any more. With `start`, where it was moved.
       */
      during?: { start: number; end: number };
      /** The «¿Movés …?» of the Bandeja was answered: not asked again that day. */
      asked?: boolean;
      /** What the ↶ calls it (default «mover o sacar una comida»); with it, an answer that moves nothing leaves no ↶. */
      label?: string;
      now: number;
    }
  /** Minutes kept for one event (after «Eliminar lugar») changed, or forgotten (`null`). */
  | { type: "eventTravelMinutes"; eventId: string; minutes: number | null; now: number }
  /** How to get to one event just that once; null goes back to the place's own mode. */
  | { type: "tripMode"; eventId: string; mode: TravelMode | null; now: number }
  | {
      type: "tripMinutes";
      eventId: string;
      /** Null forgets both ways. */
      minutes: number | null;
      /** Which way `minutes` is: there (home → event, the default) or back (event → home). */
      way?: "there" | "back";
      start?: number;
      now: number;
    }
  /** Deletes an event address but keeps its minutes on each event that used it. */
  | { type: "dropSpotAddress"; key: string; now: number }
  /**
   * Takes «Eliminar lugar» back: the address returns (unless a newer one took its key)
   * and each event's kept minutes go back to what they were (`before`), unless they
   * changed since.
   */
  | {
      type: "restoreSpot";
      spot: Spot;
      before: Record<string, EventTravel | undefined>;
      now: number;
    }
  /** A flexible event goes back to its own time in the plan. */
  | { type: "unmoveEvent"; eventId: string; now: number }
  /** A flexible event is planned at `start`–`end` until the calendar shows it moved. */
  | { type: "moveEvent"; eventId: string; start: number; end: number; now: number }
  /** Back to the plan as it was before the last reorganization. */
  /** `only`: the version to take back; if another is on top now, nothing happens. */
  | { type: "undoPlan"; only?: PlanVersion; now: number }
  /** A title from the class calendar: a new materia, or just an event (a talk…). */
  | { type: "classTitle"; title: string; as: "materia" | "event"; now: number }
  /** A class-calendar title that is another name of an existing materia. */
  | { type: "classOf"; title: string; activityId: string; now: number }
  /** An activity from before the distinction is a materia or a routine. */
  | { type: "sortActivity"; activityId: string; as: "materia" | "rutina"; now: number }
  /** An activity that was really part of a materia (its evaluations): merged into it. */
  | { type: "mergeActivity"; activityId: string; into: string; now: number }
  /** An evaluation waiting under "Sin materia" belongs to this materia. */
  | { type: "assignSubject"; taskId: string; activityId: string; now: number }
  /** A new materia by name, taking the evaluation `taskId` if given. */
  | { type: "newSubject"; name: string; taskId?: string; now: number }
  /** Weekly study time for a materia beyond its evaluations (0 removes it). */
  | { type: "weeklyStudy"; activityId: string; minutes: number; now: number }
  /** A routine (gym…) the plan places `sessionsPerWeek` times a week. */
  | {
      type: "saveRoutine";
      name: string;
      sessionsPerWeek: number;
      sessionMinutes: number;
      /** The hours it may be placed in; none: any time. */
      validHours?: ValidHours;
      /** Its colour (one of `PALETTE` no one has); otherwise the first free one. */
      color?: string;
      now: number;
    };
