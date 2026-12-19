"use client";

import { useState } from "react";

export default function LoginForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      window.location.href = "/";
    } else {
      setError(res?.status === 401 ? "That password didn't work." : "Couldn't sign in. Try again.");
    }
  }

  return (
    <form onSubmit={submit} className="login-form">
      <input
        type="password"
        autoComplete="current-password"
        placeholder="Password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoFocus
        aria-label="Password"
      />
      <button type="submit" disabled={busy || !password}>
        {busy ? "Opening…" : "Open the board"}
      </button>
      {error && <p className="login-error">{error}</p>}
    </form>
  );
}
