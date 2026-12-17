import { type RefObject, useEffect } from "react";

/** A finger that travels this far was scrolling, not tapping the field. */
const TAP_SLOP_PX = 10;

/**
 * Focuses a field in a sheet without the page moving under it. On iOS, a tap that opens the
 * keyboard on a field inside a fixed sheet scrolls the page a few pixels, and the sheet first
 * jumps to where it ends up and then slides there, so the screen shakes. iOS reads where the
 * field is in the instant it takes focus: here, in that instant only, the field is far above the
 * screen, so there is nothing to scroll to, and it is back before the next frame is drawn.
 * A tap on a field that already has focus is left alone, so it still places the cursor.
 */
export function useFocusInPlace(field: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const input = field.current;
    if (!input) return;
    let start: { x: number; y: number } | null = null;
    const onStart = (e: TouchEvent) => {
      const t = e.touches.length === 1 ? e.touches.item(0) : null;
      start = t ? { x: t.clientX, y: t.clientY } : null;
    };
    const onEnd = (e: TouchEvent) => {
      const t = e.changedTouches.item(0);
      const from = start;
      start = null;
      if (!from || !t || document.activeElement === input || input.disabled) return;
      if (Math.hypot(t.clientX - from.x, t.clientY - from.y) > TAP_SLOP_PX) return;
      e.preventDefault();
      const before = input.style.transform;
      input.style.transform = "translateY(-100000px)";
      input.focus({ preventScroll: true });
      input.style.transform = before;
    };
    input.addEventListener("touchstart", onStart, { passive: true });
    input.addEventListener("touchend", onEnd, { passive: false });
    return () => {
      input.removeEventListener("touchstart", onStart);
      input.removeEventListener("touchend", onEnd);
    };
  }, [field]);
}
