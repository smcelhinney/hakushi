import { useState } from "react";
import { api, ApiError } from "../api";
import { HakushiLockup } from "./Brand";

export function Login({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(token);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "That token doesn't match." : "Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <h1 className="login-brand"><HakushiLockup height={52} title="Hakushi" /></h1>
        <p className="muted">Paste your owner token (OWNER_TOKEN in .env).</p>
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="Owner token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        {error && <div className="form-error">{error}</div>}
        <button className="btn primary" disabled={!token || busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
