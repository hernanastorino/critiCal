import type { CSSProperties } from "react";
import { MINUTE, zonedInstant } from "../engine.js";
import { weekdayShort } from "../format.js";
import { dayGaps, dayLanes, position } from "./weekGeometry.js";
import { Loupe } from "./weekLoupe.js";
import { colorOf } from "./weekModel.js";
import { dayPills, type PillContext } from "./weekPills.js";
import { clock, mealKey } from "./weekShared.js";

/** Where the hours fall, for the hour lines of the Liquid Glass look (glass.css). */
export function hourLines(startMin: number, span: number): CSSProperties {
  return {
    "--hour": `${(60 / span) * 100}%`,
    "--hour-at": `${(((60 - (startMin % 60)) % 60) / 60) * 100}%`,
  } as CSSProperties;
}

/** A day's column; today's is tinted in the Liquid Glass look. */
function dayClass(d: string, today: string): string {
  return d === today ? "day today" : "day";
}

/** While dragging: the landing start and end, in red on the hour axis. */
export const dragMarksOf = ({ drag }: PillContext): number[] =>
  drag?.active && drag.target ? [drag.target.minute, drag.target.minute + drag.minutes] : [];

/** What the ghost and the loupe are drawn with: the block's color, or the meals'. */
function dragColorOf({ data, drag }: PillContext) {
  const block = drag ? data.plan.find((b) => b.id === drag.id) : undefined;
  if (block) return colorOf(data, block);
  return drag?.meal ? "var(--meal)" : undefined;
}

/** The names of the days; the one the inbox sent us to is marked and takes the focus. */
export function DayHeads({
  dates,
  tz,
  today,
  day,
  dayRef,
}: {
  dates: string[];
  tz: string;
  today: string;
  day?: string;
  dayRef: React.RefObject<HTMLDivElement | null>;
}) {
  return dates.map((d) => {
    const noon = zonedInstant(tz, d, 720);
    const marked = d === day;
    return (
      <div
        key={d}
        className={`day-head${d === today ? " today" : ""}${marked ? " marked" : ""}`}
        tabIndex={marked ? -1 : undefined}
        ref={marked ? dayRef : undefined}
        aria-current={marked ? "date" : undefined}
      >
        {weekdayShort(tz, noon)}
        <b>{Number(d.slice(8))}</b>
      </div>
    );
  });
}

export function HourAxis({
  startMin,
  endMin,
  dragMarks,
}: {
  startMin: number;
  endMin: number;
  dragMarks: number[];
}) {
  const span = endMin - startMin;
  const hourMarks = [9, 12, 15, 18, 21].filter((h) => h * 60 > startMin && h * 60 < endMin);
  return (
    <div className="hours" aria-hidden>
      {hourMarks.map((h) => (
        <span
          key={h}
          className={dragMarks.includes(h * 60) ? "hot" : undefined}
          style={{ top: `${((h * 60 - startMin) / span) * 100}%` }}
        >
          {h}
        </span>
      ))}
      {dragMarks
        .filter((m) => !hourMarks.includes(m / 60))
        .map((m) => (
          <span
            key={`drag-${m}`}
            className="hot"
            style={{ top: `${((m - startMin) / span) * 100}%` }}
          >
            {clock(m)}
          </span>
        ))}
    </div>
  );
}

/** Where the dragged block or meal would land in day `d`. */
function ghost(ctx: PillContext, d: string) {
  const { drag, tz } = ctx;
  const color = dragColorOf(ctx);
  if (!drag?.active || drag.target?.date !== d || !color) return null;
  const start = zonedInstant(tz, d, drag.target.minute);
  const style = position(ctx, d, { start, end: start + drag.minutes * MINUTE });
  return (
    style && (
      <div
        className="pill planned ghost"
        aria-hidden
        style={{ ...style, ["--c" as string]: color }}
      />
    )
  );
}

function nowLine({ now, today, tz, startMin, endMin }: PillContext, d: string) {
  if (d !== today) return null;
  const top = zonedInstant(tz, d, startMin);
  const bottom = zonedInstant(tz, d, endMin);
  if (!(now > top && now < bottom)) return null;
  return <div className="now-line" style={{ top: `${((now - top) / (bottom - top)) * 100}%` }} />;
}

export function dayColumn(ctx: PillContext, d: string) {
  const lane = dayLanes(ctx, d);
  const gaps = dayGaps(ctx, d, lane);
  return (
    <div key={d} className={dayClass(d, ctx.today)} data-date={d}>
      {dayPills(ctx, d, lane, gaps)}
      {ghost(ctx, d)}
      {nowLine(ctx, d)}
    </div>
  );
}

/** The lines across the week at the start and end of where the drag would land. */
export function Guides({
  marks,
  startMin,
  span,
}: {
  marks: number[];
  startMin: number;
  span: number;
}) {
  if (marks.length === 0) return null;
  return (
    <div className="guides" aria-hidden>
      {marks.map((m) => (
        <div key={m} className="guide" style={{ top: `${((m - startMin) / span) * 100}%` }} />
      ))}
    </div>
  );
}

export function dragLoupe(ctx: PillContext) {
  const { data, drag, items, meals } = ctx;
  const color = dragColorOf(ctx);
  if (!drag?.active || !drag.target || !color) return null;
  return (
    <Loupe
      x={drag.x}
      y={drag.y}
      date={drag.target.date}
      minute={drag.target.minute}
      minutes={drag.minutes}
      color={color}
      items={items.filter((i) => i.id !== drag.id)}
      meals={meals.filter((m) => mealKey(m) !== drag.id)}
      colorOf={(b) => colorOf(data, b)}
    />
  );
}
