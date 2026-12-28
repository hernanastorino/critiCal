import type { SupabaseClient } from "@supabase/supabase-js";
import { useState } from "react";
import { TextField } from "./components/ui/field.js";

/**
 * Development only: signs in with the local test account (supabase/seed.sql). Shown
 * when the app runs with `npm run dev` against the local Supabase, never in a build.
 */
export function DevLogin({ client }: { client: SupabaseClient }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="dev-login"
      aria-label="Cuenta de prueba local"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        void client.auth
          .signInWithPassword({ email: email.trim(), password })
          .then(({ error: e }) => {
            if (e) setError("Email o contraseña incorrectos. Están en supabase/seed.sql.");
          })
          .catch(() => {
            setError("No se pudo llegar al Supabase local. ¿Corre `supabase start`?");
          })
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      <p className="meta">Solo en desarrollo: cuenta de prueba local</p>
      <TextField
        label="Email"
        type="email"
        autoComplete="username"
        value={email}
        onChange={(e) => {
          setEmail(e.target.value);
        }}
        required
      />
      <TextField
        label="Contraseña"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
        }}
        required
      />
      {error && (
        <p className="meta" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn" disabled={busy}>
        {busy ? "Entrando…" : "Entrar con la cuenta de prueba"}
      </button>
    </form>
  );
}
