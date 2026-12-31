import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";
import { ACCESS_LOST } from "./Connected.js";

/**
 * Invitation only: an account not on the owner's list sees why, instead of an empty
 * app. Invited accounts never wait for the answer; when it cannot be had (offline),
 * the app opens as usual and the database still keeps others' data out.
 */
export function InviteGate({
  client,
  session,
  onSignOut,
  children,
}: {
  client: SupabaseClient;
  session: Session;
  onSignOut: () => void;
  children: React.ReactNode;
}) {
  const [blocked, setBlocked] = useState(false);
  const uid = session.user?.id;
  // Only the latest question's answer counts: an older one arriving late is ignored.
  const latest = useRef(0);
  /** Asks whether this account is invited; returns a cancel for effects. */
  const check = useCallback(() => {
    let cancelled = false;
    const asked = ++latest.current;
    void Promise.resolve()
      .then(() => client.rpc("my_access"))
      .then(({ data, error }) => {
        const invited = (data as { invited?: boolean } | null)?.invited;
        if (cancelled || asked !== latest.current) return;
        if (!error && typeof invited === "boolean") setBlocked(!invited);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client]);
  // Asked for each account signed in, and again on coming back to the app: an
  // invitation given or taken away meanwhile shows up.
  useEffect(() => (uid ? check() : undefined), [check, uid]);
  // The database refused the account for lack of access: asked again at once.
  useEffect(() => {
    const lost = () => void check();
    window.addEventListener(ACCESS_LOST, lost);
    return () => {
      window.removeEventListener(ACCESS_LOST, lost);
    };
  }, [check]);
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
    };
  }, [check]);
  if (!blocked) return <>{children}</>;
  return (
    <main className="login">
      <img src="/icon-192.png" alt="" />
      <h1>critiCal</h1>
      <p>Esta app es por invitación.</p>
      <p className="meta">
        {session.user?.email ? `${session.user.email} no está invitado. ` : ""}Pedile a quien te
        pasó la app que te agregue.
      </p>
      <button type="button" className="btn primary" onClick={() => void check()}>
        Volver a probar
      </button>
      <button type="button" className="btn" onClick={onSignOut}>
        Salir
      </button>
    </main>
  );
}
