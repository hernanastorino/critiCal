import { MINUTE, type PlanBlock, zonedInstant } from "../engine.js";
import { time, weekdayShort } from "../format.js";
import { useStore } from "../store.js";
import { clock, type Item, type MealBubble, mealKey, mealName } from "./weekShared.js";

/** Minutes shown above and below the dragged block in the loupe. */
const LOUPE_MARGIN = 90;
const LOUPE_HEIGHT = 150;
const LOUPE_WIDTH = 180;

/**
 * A magnified slice of the landing day that floats above the finger, so the
 * target is readable even though the finger covers the block.
 */
export function Loupe(props: {
  x: number;
  y: number;
  date: string;
  minute: number;
  minutes: number;
  color: string;
  items: Item[];
  meals: MealBubble["meal"][];
  colorOf: (b: PlanBlock) => string;
}) {
  const { data } = useStore();
  const tz = data.settings.timezone;
  const { date, minute, minutes } = props;
  const from = minute - LOUPE_MARGIN;
  const to = minute + minutes + LOUPE_MARGIN;
  const midnight = zonedInstant(tz, date, 0);
  const y = (m: number) => ((m - from) / (to - from)) * LOUPE_HEIGHT;
  const box = (start: number, end: number) => {
    const s = Math.max(start, from);
    const e = Math.min(end, to);
    return e > s ? { top: y(s), height: y(e) - y(s) } : null;
  };
  const hoursIn = [];
  for (let h = Math.ceil(from / 60); h * 60 < to; h++) hoursIn.push(h * 60);
  const left = Math.min(
    Math.max(props.x - LOUPE_WIDTH / 2, 8),
    window.innerWidth - LOUPE_WIDTH - 8,
  );
  const above = props.y - LOUPE_HEIGHT - 70;
  const start = midnight + minute * MINUTE;
  return (
    <div
      className="loupe"
      role="status"
      style={{ left, top: above > 8 ? above : props.y + 40, width: LOUPE_WIDTH }}
    >
      <div className="loupe-head">
        {weekdayShort(tz, start)} {Number(date.slice(8))} · {time(tz, start)}–
        {time(tz, start + minutes * MINUTE)}
      </div>
      <div className="loupe-body" style={{ height: LOUPE_HEIGHT }}>
        {hoursIn.map((m) => (
          <div key={m} className="loupe-hour" style={{ top: y(m) }}>
            <span>{clock(m)}</span>
          </div>
        ))}
        {props.meals.map((m) => {
          const b = box((m.at.start - midnight) / MINUTE, (m.at.end - midnight) / MINUTE);
          return (
            b && (
              <div key={mealKey(m)} className="loupe-item meal" style={b}>
                {mealName(m)}
              </div>
            )
          );
        })}
        {props.items.map((i) => {
          const b = box((i.start - midnight) / MINUTE, (i.end - midnight) / MINUTE);
          if (!b) return null;
          return i.kind === "event" ? (
            <div key={i.id} className={`loupe-item fixed${i.event.busy ? "" : " free"}`} style={b}>
              {i.event.title}
            </div>
          ) : (
            <div
              key={i.id}
              className="loupe-item planned"
              style={{ ...b, ["--c" as string]: props.colorOf(i.block) }}
            />
          );
        })}
        <div
          className="loupe-item target"
          style={{ ...box(minute, minute + minutes), ["--c" as string]: props.color }}
        />
      </div>
    </div>
  );
}
