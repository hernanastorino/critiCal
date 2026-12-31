import { createPortal } from "react-dom";
import { RoyLine } from "./components/Roy.js";

/** Says that a change was not saved because the database refused it (and lets it go). */
export function SaveRefused({
  refused,
  others,
  stuck,
  lostAccess,
  onDismiss,
}: {
  refused?: number;
  others?: boolean;
  stuck?: boolean;
  lostAccess?: boolean;
  onDismiss: () => void;
}) {
  if (lostAccess) {
    return createPortal(
      <div className="notices over">
        <div className="notice error" role="alert">
          <RoyLine anim="desarmado">Tu cuenta ya no tiene acceso a critiCal.</RoyLine>
        </div>
      </div>,
      document.body,
    );
  }
  if (!refused) return null;
  const what =
    refused === 1 ? "un cambio: tiene datos que" : `${refused} cambios: tienen datos que`;
  return createPortal(
    <div className="notices over">
      <div className="notice error" role="alert">
        <RoyLine anim="desarmado">
          {stuck
            ? "No pude guardar ni deshacer este cambio; recargá cuando vuelva la conexión."
            : `No se pudo guardar ${what} la base no acepta, así que volvió a como estaba.${others ? " Lo demás sí se guardó." : ""} Ya avisamos del error.`}
        </RoyLine>
        <button type="button" className="btn small" onClick={onDismiss}>
          Entendido
        </button>
      </div>
    </div>,
    document.body,
  );
}
