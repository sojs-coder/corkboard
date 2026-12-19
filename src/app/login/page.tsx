import { connection } from "next/server";
import { redirect } from "next/navigation";
import LoginForm from "@/components/LoginForm";
import Unavailable from "@/components/Unavailable";
import { currentAccount } from "@/lib/access";
import { accountsConfig } from "@/lib/accounts/config";
import { accountsReady } from "@/lib/accounts/db";
import { authMode, isSignedIn } from "@/lib/auth";

export default async function Login() {
  // Rendered per request: sign-in state and settings are read at request time.
  await connection();
  if (accountsConfig().mode !== "off") {
    if (accountsConfig().mode !== "on" || !(await accountsReady())) return <Unavailable />;
    if (await currentAccount()) redirect("/");
    return (
      <main className="login">
        <div className="login-card">
          <h1>Vision board</h1>
          <LoginForm withEmail />
        </div>
      </main>
    );
  }
  if (await isSignedIn()) redirect("/");
  const mode = authMode();
  return (
    <main className="login">
      <div className="login-card">
        <h1>Vision board</h1>
        {mode === "misconfigured" ? (
          <p className="login-note">
            This server has no password set. Set AUTH_PASSWORD (and AUTH_SECRET) and restart it.
          </p>
        ) : (
          <LoginForm />
        )}
      </div>
    </main>
  );
}
