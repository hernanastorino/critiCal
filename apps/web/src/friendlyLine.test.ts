import { describe, expect, it } from "vitest";
import { optionLine } from "./friendly.js";

describe("optionLine con la lista vacía", () => {
  it("nunca dice «todo menos» sin nombres", () => {
    const option = { kind: "use-free-time", label: "x", result: { feasible: true, status: [] } };
    expect(optionLine(option as Parameters<typeof optionLine>[0], true, [])).not.toContain(
      "todo menos",
    );
  });
});
