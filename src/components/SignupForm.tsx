"use client";

import { useState, useSyncExternalStore } from "react";

// The invite travels after "#" in the link, so it never reaches the server
// until this form sends it in a request body.
const subscribe = (fn: () => void) => {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
};
const readInvite = () => new URLSearchParams(window.location.hash.slice(1)).get("invite") ?? "";

export default function SignupForm() {
  const invite = useSyncExternalStore(subscribe, readInvite, () => "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invite, email, password }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      history.replaceState(null, "", "/signup");
      window.location.href = "/";
      return;
    }
    const msg = ((await res?.json().catch(() => null)) as { error?: string } | null)?.error;
    setError(msg ?? "Couldn't make the account. Try again.");
  }

  if (!invite) return <p className="login-note">You need an invite link to make an account.</p>;
  return (
    <form onSubmit={submit} className="login-form">
      <input
        type="email"
        autoComplete="username"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoFocus
        aria-label="Email"
      />
      <input
        type="password"
        autoComplete="new-password"
        placeholder="New password (10+ characters)"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        aria-label="New password"
      />
      <button type="submit" disabled={busy || !email || password.length < 10}>
        {busy ? "Making…" : "Make my board"}
      </button>
      {error && <p className="login-error">{error}</p>}
    </form>
  );
}
