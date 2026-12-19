"use client";

import { useState } from "react";

export default function LoginForm({ withEmail = false }: { withEmail?: boolean }) {
  const [email, setEmail] = useState("");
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
      body: JSON.stringify(withEmail ? { email, password } : { password }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      window.location.href = "/";
    } else if (res?.status === 429) {
      setError("Too many tries. Wait a few minutes.");
    } else {
      setError(
        res?.status === 401
          ? withEmail
            ? "That email and password didn't work."
            : "That password didn't work."
          : "Couldn't sign in. Try again.",
      );
    }
  }

  return (
    <form onSubmit={submit} className="login-form">
      {withEmail && (
        <input
          type="email"
          autoComplete="username"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
          aria-label="Email"
        />
      )}
      <input
        type="password"
        autoComplete="current-password"
        placeholder="Password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoFocus={!withEmail}
        aria-label="Password"
      />
      <button type="submit" disabled={busy || !password || (withEmail && !email)}>
        {busy ? "Opening…" : "Open the board"}
      </button>
      {error && <p className="login-error">{error}</p>}
    </form>
  );
}
