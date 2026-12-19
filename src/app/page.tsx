import { connection } from "next/server";
import { redirect } from "next/navigation";
import Board from "@/components/Board";
import { authMode, isSignedIn } from "@/lib/auth";
import { getStore } from "@/lib/store";

export default async function Home() {
  // Rendered per request: sign-in state and settings are read at request time.
  await connection();
  if (!(await isSignedIn())) redirect("/login");
  const board = await (await getStore()).getBoard();
  return <Board initial={board} canSignOut={authMode() === "password"} />;
}
