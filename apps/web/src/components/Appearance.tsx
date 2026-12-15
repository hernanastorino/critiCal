import { useEffect, useState } from "react";
import { getUi, onUi, setUi, type Ui } from "../ui.js";

/** The look this device has, kept in step with a change made here or in another tab. */
export function useUi(): Ui {
  const [ui, setState] = useState<Ui>(getUi);
  useEffect(() => onUi(setState), []);
  return ui;
}

/** «Apariencia» (SPEC §19): one switch between Liquid Glass and the classic look. */
export function Appearance() {
  const ui = useUi();
  return (
    <>
      <label className="check">
        <input
          type="checkbox"
          role="switch"
          checked={ui === "glass"}
          aria-checked={ui === "glass"}
          onChange={(e) => {
            setUi(e.currentTarget.checked ? "glass" : "legacy");
          }}
        />
        <span>Usar Liquid Glass</span>
      </label>
      <p className="meta">
        {ui === "glass"
          ? "Barras y hojas de vidrio, al estilo de Apple. Apagalo para volver a la apariencia clásica."
          : "Ahora tenés la apariencia clásica. Prendelo para pasar a Liquid Glass, con barras y hojas de vidrio."}{" "}
        Se guarda en este dispositivo y cambia al instante; tus datos son los mismos.
      </p>
    </>
  );
}
