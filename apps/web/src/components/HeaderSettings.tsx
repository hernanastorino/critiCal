import { GearIcon } from "./icons.js";
import { useUi } from "./useUi.js";

/** Ajustes in a screen's header, Liquid Glass only (SPEC §19): the week has it in its tools. */
export function HeaderSettings({ onSettings }: { onSettings?: () => void }) {
  const ui = useUi();
  if (ui !== "glass" || !onSettings) return null;
  return (
    <button type="button" className="icon-btn" aria-label="Ajustes" onClick={onSettings}>
      <GearIcon />
    </button>
  );
}
