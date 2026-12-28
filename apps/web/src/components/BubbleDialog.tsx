import { type CSSProperties, useRef } from "react";
import { useModal } from "./modal.js";

/** Where a bubble opened by a tap at `y` goes: below it, or above when it would reach the tab bar. */
export function cardTop(y: number, height: number) {
  const room = window.innerHeight - 80 - height;
  return Math.max(8, Math.min(y > window.innerHeight * 0.6 ? y - height : y + 14, room));
}

/**
 * The small window of a block, event or meal: a dialog. Focus goes into it, Escape closes it
 * and gives the focus back to what was tapped, and the rest of the screen is inert meanwhile.
 */
export function BubbleDialog({
  label,
  onClose,
  style,
  children,
}: {
  label: string;
  onClose: () => void;
  style: CSSProperties;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="bubble-card"
      // Where it sits is clamped in CSS, so a resize (a rotation) never pushes it off screen;
      // the room left under it, minus the tab bar, is never below 10rem: a tall card scrolls inside.
      style={
        {
          ...style,
          "--bubble-top": `min(${Number(style.top ?? 0)}px, max(8px, calc(100dvh - 80px - 10rem)))`,
          top: "var(--bubble-top)",
          maxHeight: "calc(100dvh - var(--bubble-top) - 80px)",
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}
