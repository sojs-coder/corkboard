import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { gfetch, GoogleError, type GoogleAccount } from "./auth";

/**
 * Gmail for the unified inbox: list threads across connected accounts,
 * read one, mark read / archive, send. Plain fetch through gfetch.
 */

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const PAGE = 20;
export const ACCOUNT_COLORS = ["#2f6fdf", "#d9622b", "#2e9d5b", "#a04fd1", "#c7a113", "#d63f74", "#178d99", "#6b6b6b"];

/** Gmail and Google ids: letters, digits, - and _. */
export const isGid = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);

// ---- pure helpers -------------------------------------------------------

export type Addr = { name: string; email: string };

/** "Ann Lee" <ann@x.com>, ann@x.com, or =?UTF-8?..?= names. */
export function parseFrom(header: string): Addr {
  const h = decodeWords(header ?? "").trim();
  const m = /^(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(h);
  if (m) {
    const name = m[1].trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim();
    return { name: name || m[2].split("@")[0], email: m[2].toLowerCase() };
  }
  const e = /[^\s<>,;"]+@[^\s<>,;"]+/.exec(h)?.[0] ?? "";
  return { name: e ? e.split("@")[0] : h, email: e.toLowerCase() };
}

/** Every address in a To/Cc header. */
export const parseAddrs = (header: string): Addr[] => splitAddrs(header).map(parseFrom).filter((a) => a.email);

/** A To/Cc header split on commas outside quotes. */
function splitAddrs(header: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (const ch of header ?? "") {
    if (ch === '"') q = !q;
    if (ch === "," && !q) out.push(cur), (cur = "");
    else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** RFC 2047 encoded words (=?charset?B|Q?...?=). */
export function decodeWords(s: string): string {
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (_, cs: string, enc: string, data: string) => {
    const bytes = enc.toUpperCase() === "B"
      ? Buffer.from(data, "base64")
      : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
    return decodeBytes(bytes, cs);
  });
}

function decodeBytes(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Gmail snippets come HTML-escaped. */
export const unescapeHtml = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = /x/i.test(e[1]) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });

type Header = { name: string; value: string };
export type Part = { mimeType?: string; filename?: string; headers?: Header[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] };

export type Attachment = { id: string; name: string; mime: string; size: number };

/** File parts of a message. ponytail: only parts Gmail stored with an attachmentId (it does for every named file part in format=full). */
export function attachmentsOf(payload: Part): Attachment[] {
  const out: Attachment[] = [];
  const walk = (p: Part) => {
    p.parts?.forEach(walk);
    if (p.filename && p.body?.attachmentId)
      out.push({ id: p.body.attachmentId, name: p.filename, mime: p.mimeType || "application/octet-stream", size: p.body.size ?? 0 });
  };
  walk(payload);
  return out;
}

export const header = (hs: Header[] | undefined, name: string) =>
  hs?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

/** The text/plain and text/html bodies of a message payload (first of each, attachments skipped). */
export function messageBody(payload: Part): { text: string; html: string } {
  let text = "", html = "";
  const walk = (p: Part) => {
    if (p.parts?.length) return p.parts.forEach(walk);
    if (p.filename || !p.body?.data) return;
    const type = (p.mimeType ?? "").toLowerCase();
    if (type !== "text/plain" && type !== "text/html") return;
    const charset = /charset="?([^";\s]+)/i.exec(header(p.headers, "Content-Type"))?.[1];
    const s = decodeBytes(Buffer.from(p.body.data, "base64url"), charset);
    if (type === "text/plain" && !text) text = s;
    if (type === "text/html" && !html) html = s;
  };
  walk(payload);
  return { text, html };
}

/** Header values must not carry line breaks. */
export const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

const encodeWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

/** An outgoing file: data is standard base64. */
export type OutFile = { name: string; mime: string; data: string };
export type Outgoing = { from: string; to: string; cc?: string; subject: string; body: string; inReplyTo?: string; references?: string; files?: OutFile[] };

const wrap76 = (b64: string) => (b64.match(/.{1,76}/g) ?? []).join("\r\n");
/** Quoted parameter value: no quotes, backslashes or line breaks; non-ASCII names use RFC 2047 (what mail clients read). */
const fileParam = (name: string) => encodeWord(oneLine(name).replace(/["\\]/g, "_").slice(0, 200) || "file");

/** An RFC 2822 message, base64url, ready for messages.send. */
export function buildRaw(m: Outgoing): string {
  const lines = [
    `From: ${oneLine(m.from)}`,
    `To: ${oneLine(m.to)}`,
    ...(m.cc && oneLine(m.cc) ? [`Cc: ${oneLine(m.cc)}`] : []),
    `Subject: ${encodeWord(oneLine(m.subject))}`,
    ...(m.inReplyTo && oneLine(m.inReplyTo) ? [`In-Reply-To: ${oneLine(m.inReplyTo)}`] : []),
    ...(m.references && oneLine(m.references) ? [`References: ${oneLine(m.references)}`] : []),
    "MIME-Version: 1.0",
  ];
  const text = ['Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(m.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64"))];
  if (!m.files?.length) lines.push(...text);
  else {
    const b = `cb_${randomBytes(12).toString("hex")}`;
    lines.push(`Content-Type: multipart/mixed; boundary="${b}"`, "", `--${b}`, ...text);
    for (const f of m.files) {
      const mime = /^[\w.+-]+\/[\w.+-]+$/.test(f.mime) ? f.mime : "application/octet-stream";
      lines.push(`--${b}`, `Content-Type: ${mime}; name="${fileParam(f.name)}"`, `Content-Disposition: attachment; filename="${fileParam(f.name)}"`,
        "Content-Transfer-Encoding: base64", "", wrap76(f.data));
    }
    lines.push(`--${b}--`, "");
  }
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

/** Comma-separated addresses, each roughly valid. Null if any isn't. */
export function cleanRecipients(v: unknown, required: boolean): string | null {
  if (typeof v !== "string") return required ? null : "";
  const s = oneLine(v);
  if (!s) return required ? null : "";
  const addrs = parseAddrs(s);
  const parts = splitAddrs(s);
  if (!addrs.length || addrs.length !== parts.length || addrs.length > 50) return null;
  if (!addrs.every((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email))) return null;
  return s.slice(0, 4000);
}

async function pmap<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

// ---- API ----------------------------------------------------------------

export type ThreadRow = {
  id: string; account: string; from: Addr; subject: string; snippet: string; date: number; unread: boolean; count: number;
};

type RawMsg = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part };

/**
 * One page of inbox threads per account, merged newest first. `tokens`
 * maps account id → pageToken; when given, only those accounts are asked.
 */
export async function inbox(
  accountId: string,
  accounts: GoogleAccount[],
  opts: { q?: string; unread?: boolean; tokens?: Record<string, string> },
): Promise<{ threads: ThreadRow[]; tokens: Record<string, string>; errors: { account: string; error: string }[] }> {
  const asked = opts.tokens ? accounts.filter((a) => opts.tokens![a.id]) : accounts;
  const tokens: Record<string, string> = {};
  const errors: { account: string; error: string }[] = [];
  const lists = await Promise.all(asked.map(async (a) => {
    const p = new URLSearchParams({ maxResults: String(PAGE), labelIds: "INBOX" });
    if (opts.unread) p.append("labelIds", "UNREAD");
    if (opts.q) p.set("q", opts.q);
    if (opts.tokens?.[a.id]) p.set("pageToken", opts.tokens[a.id]);
    try {
      const r = await gfetch<{ threads?: { id: string }[]; nextPageToken?: string }>(accountId, a.id, `${API}/threads?${p}`);
      if (r.nextPageToken) tokens[a.id] = r.nextPageToken;
      return (r.threads ?? []).map((t) => ({ account: a, id: t.id }));
    } catch (e) {
      errors.push({ account: a.id, error: e instanceof Error ? e.message : String(e) });
      return [];
    }
  }));
  const meta = new URLSearchParams({ format: "metadata" });
  for (const h of ["From", "Subject", "Date"]) meta.append("metadataHeaders", h);
  const rows = await pmap(lists.flat(), 8, async ({ account, id }): Promise<ThreadRow | null> => {
    try {
      const t = await gfetch<{ id: string; messages?: RawMsg[] }>(accountId, account.id, `${API}/threads/${encodeURIComponent(id)}?${meta}`);
      const msgs = t.messages ?? [];
      if (!msgs.length) return null;
      const last = msgs[msgs.length - 1];
      // The latest message from someone else, so replies you sent don't hide who wrote.
      const theirs = [...msgs].reverse().find((m) => parseFrom(header(m.payload?.headers, "From")).email !== account.email) ?? last;
      return {
        id: t.id,
        account: account.id,
        from: parseFrom(header(theirs.payload?.headers, "From")),
        subject: decodeWords(header(msgs[0].payload?.headers, "Subject")),
        snippet: unescapeHtml(last.snippet ?? ""),
        date: Number(last.internalDate ?? 0),
        unread: msgs.some((m) => m.labelIds?.includes("UNREAD")),
        count: msgs.length,
      };
    } catch {
      return null;
    }
  });
  const threads = rows.filter((r): r is ThreadRow => !!r).sort((a, b) => b.date - a.date);
  return { threads, tokens, errors };
}

export type Message = {
  id: string; from: Addr; to: Addr[]; cc: Addr[]; subject: string; date: number;
  text: string; html: string; messageId: string; references: string; unread: boolean; attachments: Attachment[];
};

export async function thread(accountId: string, gid: string, id: string): Promise<{ id: string; messages: Message[] }> {
  const t = await gfetch<{ id: string; messages?: RawMsg[] }>(accountId, gid, `${API}/threads/${encodeURIComponent(id)}?format=full`);
  return {
    id: t.id,
    messages: (t.messages ?? []).map((m) => {
      const hs = m.payload?.headers;
      return {
        id: m.id,
        from: parseFrom(header(hs, "From")),
        to: parseAddrs(decodeWords(header(hs, "To"))),
        cc: parseAddrs(decodeWords(header(hs, "Cc"))),
        subject: decodeWords(header(hs, "Subject")),
        date: Number(m.internalDate ?? 0),
        ...(m.payload ? messageBody(m.payload) : { text: "", html: "" }),
        messageId: header(hs, "Message-ID"),
        references: header(hs, "References"),
        unread: !!m.labelIds?.includes("UNREAD"),
        attachments: m.payload ? attachmentsOf(m.payload) : [],
      };
    }),
  };
}

/** Removes labels from a whole thread: UNREAD marks it read, INBOX archives it. */
export async function modifyThread(accountId: string, gid: string, id: string, change: { add?: string[]; remove?: string[] }) {
  await gfetch(accountId, gid, `${API}/threads/${encodeURIComponent(id)}/modify`, {
    method: "POST", json: { addLabelIds: change.add ?? [], removeLabelIds: change.remove ?? [] },
  });
}

/** Sends through Gmail's upload endpoint, which takes messages up to 35 MB (the plain endpoint stops near 5 MB). */
export async function send(accountId: string, account: GoogleAccount, m: Omit<Outgoing, "from">, threadId?: string): Promise<{ id: string; threadId: string }> {
  const b = `cb_${randomBytes(12).toString("hex")}`;
  const raw = Buffer.from(buildRaw({ ...m, from: account.email }), "base64url");
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(threadId ? { threadId } : {})}\r\n--${b}\r\nContent-Type: message/rfc822\r\n\r\n`),
    raw,
    Buffer.from(`\r\n--${b}--`),
  ]);
  return gfetch(accountId, account.id, "https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart", {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${b}` }, body,
  });
}

/** One attachment's bytes. */
export async function attachment(accountId: string, gid: string, messageId: string, attachmentId: string): Promise<Buffer> {
  const r = await gfetch<{ data: string }>(accountId, gid, `${API}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
  return Buffer.from(r.data, "base64url");
}

// ---- people activity ----------------------------------------------------

export type Activity = { name: string; email: string; lastAt: number | null; threads: number; capped: boolean };
const ACTIVITY_PEOPLE = 60;
const ACTIVITY_THREADS = 50;
const ACTIVITY_TTL = 10 * 60_000;
const activityCache = new Map<string, { at: number; data: Activity[] }>();

/** Per person: threads with them across all accounts (capped) and the latest one's date. Cached 10 minutes. */
export async function peopleActivity(accountId: string, accounts: GoogleAccount[], people: { name: string; email: string }[]): Promise<Activity[]> {
  const hit = activityCache.get(accountId);
  if (hit && Date.now() - hit.at < ACTIVITY_TTL) return hit.data;
  const jobs = people.slice(0, ACTIVITY_PEOPLE).flatMap((p) => accounts.map((a) => ({ p, a })));
  const found = await pmap(jobs, 6, async ({ p, a }) => {
    try {
      const q = new URLSearchParams({ q: `from:${p.email} OR to:${p.email}`, maxResults: String(ACTIVITY_THREADS) });
      const r = await gfetch<{ threads?: { id: string }[]; nextPageToken?: string }>(accountId, a.id, `${API}/threads?${q}`);
      const ts = r.threads ?? [];
      let lastAt: number | null = null;
      if (ts[0]) {
        const t = await gfetch<{ messages?: RawMsg[] }>(accountId, a.id, `${API}/threads/${encodeURIComponent(ts[0].id)}?format=minimal`);
        lastAt = Math.max(0, ...(t.messages ?? []).map((m) => Number(m.internalDate ?? 0))) || null;
      }
      return { email: p.email, n: ts.length, more: !!r.nextPageToken, lastAt };
    } catch (e) {
      if (e instanceof GoogleError && e.status === 401) throw e;
      return { email: p.email, n: 0, more: false, lastAt: null };
    }
  });
  const data = people.slice(0, ACTIVITY_PEOPLE).map((p): Activity => {
    const mine = found.filter((f) => f.email === p.email);
    const lasts = mine.map((f) => f.lastAt).filter((x): x is number => x != null);
    return {
      name: p.name, email: p.email,
      lastAt: lasts.length ? Math.max(...lasts) : null,
      threads: mine.reduce((n, f) => n + f.n, 0),
      capped: mine.some((f) => f.more),
    };
  });
  activityCache.set(accountId, { at: Date.now(), data });
  return data;
}

/** Each person's email addresses, lowercased (a contact's email field may hold several). */
export function personEmails(people: { name: string; contact: { email: string } }[]): { name: string; email: string }[] {
  const out: { name: string; email: string }[] = [];
  const seen = new Set<string>();
  for (const p of people)
    for (const e of p.contact.email.toLowerCase().split(/[\s,;]+/))
      if (e.includes("@") && !seen.has(e)) seen.add(e), out.push({ name: p.name, email: e });
  return out;
}

// ---- self-check: GMAIL_SELFTEST=1 npx vite-node src/lib/google/gmail.ts ----

if (process.env.GMAIL_SELFTEST) {
  assert.deepEqual(parseFrom('"Lee, Ann" <Ann@X.com>'), { name: "Lee, Ann", email: "ann@x.com" });
  assert.deepEqual(parseFrom("bob@y.org"), { name: "bob", email: "bob@y.org" });
  assert.deepEqual(parseFrom("=?UTF-8?B?w4lsb2RpZQ==?= <e@z.fr>"), { name: "Élodie", email: "e@z.fr" });
  assert.deepEqual(parseAddrs('"A, B" <a@b.co>, c@d.co').map((a) => a.email), ["a@b.co", "c@d.co"]);

  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
  const body = messageBody({
    mimeType: "multipart/mixed",
    parts: [
      { mimeType: "multipart/alternative", parts: [
        { mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="UTF-8"' }], body: { data: b64("héllo\nthere") } },
        { mimeType: "text/html", body: { data: b64("<p>héllo</p>") } },
      ] },
      { mimeType: "text/plain", filename: "notes.txt", body: { data: b64("attachment") } },
    ],
  });
  assert.deepEqual(body, { text: "héllo\nthere", html: "<p>héllo</p>" });
  const latin = messageBody({ mimeType: "text/plain", headers: [{ name: "Content-Type", value: "text/plain; charset=iso-8859-1" }], body: { data: Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString("base64url") } });
  assert.equal(latin.text, "café");
  assert.equal(unescapeHtml("it&#39;s &amp; &quot;ok&quot;"), `it's & "ok"`);

  const raw = Buffer.from(buildRaw({
    from: "me@x.com", to: "you@y.com\r\nBcc: evil@z.com", subject: "Hi\r\nBcc: evil@z.com", body: "line1\nline2",
    inReplyTo: "<a@b>\nX-Evil: 1", references: "<r@b> <a@b>",
  }), "base64url").toString("utf8");
  const [head, enc] = raw.split("\r\n\r\n");
  const hlines = head.split("\r\n");
  assert.ok(!hlines.some((l) => /^(Bcc|X-Evil):/i.test(l)), "no injected headers");
  assert.ok(hlines.includes("To: you@y.com Bcc: evil@z.com"));
  assert.ok(hlines.includes("Subject: Hi Bcc: evil@z.com"));
  assert.ok(hlines.includes("In-Reply-To: <a@b> X-Evil: 1"));
  assert.ok(hlines.includes("References: <r@b> <a@b>"));
  assert.equal(Buffer.from(enc.replace(/\r\n/g, ""), "base64").toString("utf8"), "line1\r\nline2");
  const uni = Buffer.from(buildRaw({ from: "a@b.co", to: "c@d.co", subject: "Ünïcode", body: "" }), "base64url").toString("utf8");
  assert.match(uni, /\r\nSubject: =\?UTF-8\?B\?w5xuw69jb2Rl\?=\r\n/);

  assert.equal(cleanRecipients("a@b.co, Ann <c@d.co>", true), "a@b.co, Ann <c@d.co>");
  assert.ok(cleanRecipients('"Lee, Ann" <a@b.co>', true));
  assert.equal(cleanRecipients("a@b.co, junk", true), null);
  assert.equal(cleanRecipients("nope", true), null);
  assert.equal(cleanRecipients("", false), "");
  const withFile = Buffer.from(buildRaw({ from: "a@b.co", to: "c@d.co", subject: "f", body: "hi",
    files: [{ name: 'x"\r\nBcc: e@v.il.pdf', mime: "text/html\r\nX: 1", data: Buffer.from("PDF").toString("base64") }] }), "base64url").toString("utf8");
  assert.match(withFile, /Content-Type: multipart\/mixed; boundary="cb_[0-9a-f]+"/);
  assert.ok(!/^(Bcc|X):/m.test(withFile), "no injected headers from file names or types");
  assert.match(withFile, /Content-Type: application\/octet-stream; name="x_ Bcc: e@v.il.pdf"/);
  assert.ok(withFile.includes(Buffer.from("PDF").toString("base64")));
  assert.deepEqual(attachmentsOf({ parts: [{ mimeType: "text/plain", body: { data: "x" } }, { filename: "a.pdf", mimeType: "application/pdf", body: { attachmentId: "AT1", size: 9 } }] }),
    [{ id: "AT1", name: "a.pdf", mime: "application/pdf", size: 9 }]);
  console.log("gmail self-check ok");
}
