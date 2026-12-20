// Client-side shapes for the Email page (mirrors #lib/google/gmail, which is server-only).

export type Addr = { name: string; email: string };
export type Acct = { id: string; email: string; color: string };
export type Row = { id: string; account: string; from: Addr; subject: string; snippet: string; date: number; unread: boolean; count: number };
export type Message = {
  id: string; from: Addr; to: Addr[]; cc: Addr[]; subject: string; date: number;
  text: string; html: string; messageId: string; references: string; unread: boolean;
  attachments: { id: string; name: string; mime: string; size: number }[];
  unsub: { post?: string; mailto?: string; link?: string } | null;
};
export type BoardRef = { id: string; name: string };

export function when(ms: number): string {
  const d = new Date(ms), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleDateString([], { year: "2-digit", month: "numeric", day: "numeric" });
}

export const fmtAddr = (a: Addr) =>
  a.name && a.name !== a.email.split("@")[0] ? `"${a.name.replace(/["\\\r\n]/g, "")}" <${a.email}>` : a.email;
