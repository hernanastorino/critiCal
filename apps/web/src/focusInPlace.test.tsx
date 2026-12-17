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
  Object.defineProperty(e, "touches", { value: type === "touchstart" ? point : [] });
  Object.defineProperty(e, "changedTouches", { value: point });
  return e;
}

describe("useFocusInPlace", () => {
  it("un toque enfoca el campo y lo deja donde estaba", () => {
    render(<Field />);
    const input = screen.getByLabelText("Buscar") as HTMLInputElement;
    const seen: string[] = [];
    input.addEventListener("focus", () => seen.push(input.style.transform));
    input.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 52, 21);
    input.dispatchEvent(end);
    expect(document.activeElement).toBe(input);
    expect(end.defaultPrevented).toBe(true);
    // Far above the screen in the instant it takes focus, back in place right after.
    expect(seen).toEqual(["translateY(-100000px)"]);
    expect(input.style.transform).toBe("");
  });

  it("un dedo que se desliza (scroll) no abre el teclado", () => {
    render(<Field />);
    const input = screen.getByLabelText("Buscar");
    input.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 50, 80);
    input.dispatchEvent(end);
    expect(document.activeElement).not.toBe(input);
    expect(end.defaultPrevented).toBe(false);
  });

  it("con el campo ya enfocado, el toque queda para mover el cursor", () => {
    render(<Field />);
    const input = screen.getByLabelText("Buscar");
    input.focus();
    input.dispatchEvent(touch("touchstart", 50, 20));
    const end = touch("touchend", 50, 20);
    input.dispatchEvent(end);
    expect(end.defaultPrevented).toBe(false);
  });
});
