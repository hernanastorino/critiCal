import { createContext, useContext } from "react";
import { GearIcon } from "./icons.js";
import { useUi } from "./useUi.js";

// eslint-disable-next-line no-unused-vars -- a parameter name in a function type
type Open = (page: true) => void;

/** How a screen with no prop for it opens Ajustes (Silos): the shell provides it. */
export const OpenSettings = createContext<Open | undefined>(undefined);

/** Ajustes in a screen's header, Liquid Glass only (SPEC §19): the week has it in its tools. */
export function HeaderSettings({ onSettings }: { onSettings?: () => void }) {
  const ui = useUi();
  const fromShell = useContext(OpenSettings);
  if (ui !== "glass" || !(onSettings ?? fromShell)) return null;
  const open = () => {
    if (onSettings) onSettings();
    else fromShell?.(true);
  };
  return (
    <button type="button" className="icon-btn" aria-label="Ajustes" onClick={open}>
      <GearIcon />
    </button>
  );
}
