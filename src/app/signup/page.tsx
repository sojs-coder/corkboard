import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import SignupForm from "@/components/SignupForm";
import Unavailable from "@/components/Unavailable";
import { currentAccount } from "@/lib/access";
import { accountsConfig } from "@/lib/accounts/config";
import { accountsReady } from "@/lib/accounts/db";

/** Only reachable with an invite link; there is no open registration. */
export default async function Signup() {
  await connection();
  const cfg = accountsConfig();
  if (cfg.mode === "off") notFound();
  if (cfg.mode !== "on" || !(await accountsReady())) return <Unavailable />;
  if (await currentAccount()) redirect("/");
  return (
    <main className="login">
      <div className="login-card">
        <h1>Vision board</h1>
        <SignupForm />
      </div>
    </main>
  );
}
