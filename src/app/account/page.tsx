import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import AccountPanel from "@/components/AccountPanel";
import Unavailable from "@/components/Unavailable";
import { currentAccount } from "@/lib/access";
import { accountsConfig } from "@/lib/accounts/config";
import { accountsReady } from "@/lib/accounts/db";
import { listInvites, listTokens } from "@/lib/accounts/service";

export default async function AccountPage() {
  await connection();
  const cfg = accountsConfig();
  if (cfg.mode === "off") notFound();
  if (cfg.mode !== "on" || !(await accountsReady())) return <Unavailable />;
  const account = await currentAccount();
  if (!account) redirect("/login");
  return (
    <main className="account">
      <AccountPanel
        email={account.email}
        isOwner={account.isOwner}
        initialTokens={await listTokens(account.id)}
        initialInvites={account.isOwner ? await listInvites(account.id) : []}
      />
    </main>
  );
}
