import { Component, type ErrorInfo, type ReactNode } from "react";
import { asError, reportError } from "../monitoring.js";
import { clearLocal } from "../offline.js";
import { resetDemo } from "../store.js";
import { RoyLine } from "./Roy.js";

/**
 * A render error shows what to do next instead of a blank screen, and goes to Sentry.
 * If the data on this device is what breaks it, reloading would break it again: the
 * second button starts over from the server's copy (or a fresh demo).
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // Anything can be thrown (even null): it is reported as an Error, with where it broke.
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    reportError(asError(error), { componentStack: (info.componentStack ?? "").slice(0, 2000) });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="login" role="alert">
        <h1>Algo falló</h1>
        <RoyLine anim="desarmado" big>
          La pantalla se trabó (no fuiste vos) y se me desarmó Roy. Recargá y seguimos.
        </RoyLine>
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            window.location.reload();
          }}
        >
          Recargar
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            // What is only on this device is lost; your account's data loads again.
            void clearLocal()
              .catch(() => undefined)
              .then(() => {
                resetDemo();
                window.location.reload();
              });
          }}
        >
          Descartar lo de este dispositivo y recargar
        </button>
        <p className="meta">
          Si vuelve a pasar, el segundo botón borra lo guardado solo en este dispositivo: lo de tu
          cuenta sigue en el servidor.
        </p>
      </main>
    );
  }
}
