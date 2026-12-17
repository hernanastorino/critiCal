import { cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useFocusInPlace } from "./components/useFocusInPlace.js";

afterEach(cleanup);

function Field() {
  const ref = useRef<HTMLInputElement>(null);
  useFocusInPlace(ref);
  return <input ref={ref} aria-label="Buscar" />;
}

/** A touch event with one finger at (x, y): jsdom has no Touch to build one with. */
function touch(type: "touchstart" | "touchend", x: number, y: number) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const point = [{ clientX: x, clientY: y }];
  const list = (items: typeof point) => ({
    length: items.length,
    item: (i: number) => items[i] ?? null,
  });
  Object.defineProperty(e, "touches", { value: list(type === "touchstart" ? point : []) });
  Object.defineProperty(e, "changedTouches", { value: list(point) });
  return e;
}

describe("useFocusInPlace", () => {
  it("un toque enfoca el campo y lo deja donde estaba", () => {
    render(<Field />);
    const field = screen.getByLabelText("Buscar");
    const seen: string[] = [];
    field.addEventListener("focus", () => seen.push(field.style.transform));
    field.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 52, 21);
    field.dispatchEvent(end);
    expect(document.activeElement).toBe(field);
    expect(end.defaultPrevented).toBe(true);
    // Far above the screen in the instant it takes focus, back in place right after.
    expect(seen).toEqual(["translateY(-100000px)"]);
    expect(field.style.transform).toBe("");
  });

  it("un dedo que se desliza (scroll) no abre el teclado", () => {
    render(<Field />);
    const field = screen.getByLabelText("Buscar");
    field.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 50, 80);
    field.dispatchEvent(end);
    expect(document.activeElement).not.toBe(field);
    expect(end.defaultPrevented).toBe(false);
  });

  it("con el campo ya enfocado, el toque queda para mover el cursor", () => {
    render(<Field />);
    const field = screen.getByLabelText("Buscar");
    field.focus();
    field.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 50, 20);
    field.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(false);
  });
});
