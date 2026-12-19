import { connection } from "next/server";
import { redirect } from "next/navigation";
import Board from "@/components/Board";
import Unavailable from "@/components/Unavailable";
import { currentAccount } from "@/lib/access";
import { accountsConfig } from "@/lib/accounts/config";
import { accountsReady, pool } from "@/lib/accounts/db";
import { authMode, isSignedIn } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { AccountStore } from "@/lib/store/account";

export default async function Home() {
  // Rendered per request: sign-in state and settings are read at request time.
  await connection();
  if (accountsConfig().mode !== "off") {
    if (accountsConfig().mode !== "on" || !(await accountsReady())) return <Unavailable />;
    const account = await currentAccount();
    if (!account) redirect("/login");
    const board = await new AccountStore(pool(), account.id).getBoard();
    return <Board initial={board} canSignOut accountLink fileBase="/api/v2/files" />;
  }
  if (!(await isSignedIn())) redirect("/login");
  const board = await (await getStore()).getBoard();
  return <Board initial={board} canSignOut={authMode() === "password"} />;
}
