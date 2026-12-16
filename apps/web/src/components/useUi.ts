import { useEffect, useState } from "react";
import { getUi, onUi, type Ui } from "../ui.js";

/** The look this device wears now (SPEC §19), and again each time it changes. */
export function useUi(): Ui {
  const [ui, setUi] = useState(getUi);
  useEffect(
    () =>
      onUi((next) => {
        setUi(next);
      }),
    [],
  );
  return ui;
}
