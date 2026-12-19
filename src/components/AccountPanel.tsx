"use client";

import Link from "next/link";
import { useState } from "react";
import type { InviteInfo, TokenInfo } from "@/lib/accounts/service";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Signed out");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? "Something went wrong.");
  return data;
}

export default function AccountPanel({
  email,
  isOwner,
  initialTokens,
  initialInvites,
}: {
  email: string;
  isOwner: boolean;
  initialTokens: TokenInfo[];
  initialInvites: InviteInfo[];
}) {
  const [tokens, setTokens] = useState(initialTokens);
  const [invites, setInvites] = useState(initialInvites);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<{ label: string; secret: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reload = async () => {
    const data = (await call("GET", "/api/account")) as { tokens: TokenInfo[]; invites: InviteInfo[] };
    setTokens(data.tokens);
    setInvites(data.invites);
  };

  const addToken = () =>
    run(async () => {
      const made = (await call("POST", "/api/account/tokens", { name })) as { name: string; token: string };
      setFresh({ label: `Credential “${made.name}”`, secret: made.token });
      setName("");
      await reload();
    });

  const revoke = (id: string) =>
    run(async () => {
      await call("DELETE", `/api/account/tokens/${id}`);
      await reload();
    });

  const addInvite = () =>
    run(async () => {
      const made = (await call("POST", "/api/account/invites", { hours: 72 })) as { path: string };
      setFresh({ label: "Invite link (one use, 3 days)", secret: `${window.location.origin}${made.path}` });
      await reload();
    });

  const withdraw = (id: string) =>
    run(async () => {
      await call("DELETE", `/api/account/invites/${id}`);
      await reload();
    });

  const signOut = (everywhere: boolean) =>
    run(async () => {
      await call("POST", "/api/logout", { everywhere });
      window.location.href = "/login";
    });

  return (
    <div className="account-card">
      <p>
        <Link href="/">← Back to the board</Link>
      </p>
      <h1>Account</h1>
      <p className="account-muted">Signed in as {email}</p>

      {fresh && (
        <div className="account-secret" role="alert">
          <strong>{fresh.label}</strong>
          <p>Copy it now. It won&apos;t be shown again.</p>
          <input readOnly value={fresh.secret} onFocus={(e) => e.currentTarget.select()} aria-label="New secret" />
          <button onClick={() => setFresh(null)}>Done</button>
        </div>
      )}
      {error && <p className="login-error">{error}</p>}

      <h2>MCP credentials</h2>
      <p className="account-muted">
        Each one lets an AI client read your board and pin notes and string to it, through{" "}
        <code>/api/mcp</code> with the header <code>Authorization: Bearer …</code>. Give each client its own,
        and revoke any you no longer use.
      </p>
      <form
        className="account-row"
        onSubmit={(e) => {
          e.preventDefault();
          addToken();
        }}
      >
        <input placeholder="Name, e.g. Laptop" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Credential name" />
        <button disabled={busy || !name.trim()}>Create</button>
      </form>
      <ul className="account-list">
        {tokens.map((t) => (
          <li key={t.id} className={t.revokedAt ? "revoked" : ""}>
            <span>
              <strong>{t.name}</strong> <code>{t.hint}</code>
              <br />
              <small>
                made {when(t.createdAt)} · last used {when(t.lastUsedAt)}
                {t.revokedAt ? ` · revoked ${when(t.revokedAt)}` : ""}
              </small>
            </span>
            {!t.revokedAt && (
              <button disabled={busy} onClick={() => revoke(t.id)}>
                Revoke
              </button>
            )}
          </li>
        ))}
        {!tokens.length && <li className="account-muted">None yet.</li>}
      </ul>

      {isOwner && (
        <>
          <h2>Invites</h2>
          <p className="account-muted">An invite link makes one account with its own empty, private board.</p>
          <button disabled={busy} onClick={addInvite}>
            New invite link
          </button>
          <ul className="account-list">
            {invites.map((i) => (
              <li key={i.id} className={i.status === "open" ? "" : "revoked"}>
                <span>
                  {i.status} · made {when(i.createdAt)} · expires {when(i.expiresAt)}
                </span>
                {i.status === "open" && (
                  <button disabled={busy} onClick={() => withdraw(i.id)}>
                    Withdraw
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Sign out</h2>
      <div className="account-row">
        <button disabled={busy} onClick={() => signOut(false)}>
          Sign out
        </button>
        <button disabled={busy} onClick={() => signOut(true)}>
          Sign out everywhere
        </button>
      </div>
    </div>
  );
}
