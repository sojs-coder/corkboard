<script lang="ts">
  import { send } from "../api";
  import PersonChip from "./PersonChip.svelte";
  import Attach, { type Picked } from "./Attach.svelte";
  import { type Acct, type BoardRef, type Message, QUOTE_CSS, fmtAddr, hasQuote, splitQuote, when } from "./types";

  let { acct, id, known, boards, onRead, onArchived, onAdded }: {
    acct: Acct; id: string; known: Map<string, string>; boards: BoardRef[];
    onRead: () => void; onArchived: () => void; onAdded: (email: string, name: string) => void;
  } = $props();

  let messages = $state<Message[] | null>(null);
  let err = $state("");
  let showHtml = $state<Record<string, boolean>>({});
  let images = $state(false);
  let reply = $state("");
  let sending = $state(false);
  let sent = $state("");
  let all = $state(false);
  let files = $state<Picked[]>([]);

  const q = $derived(`account=${encodeURIComponent(acct.id)}&id=${encodeURIComponent(id)}`);

  async function load() {
    try {
      const t = (await send("GET", `/api/email/thread?${q}`)) as { messages: Message[] };
      messages = t.messages;
      if (t.messages.some((m) => m.unread)) {
        await send("POST", "/api/email/thread", { account: acct.id, id, action: "read" });
        onRead();
      }
    } catch (e) {
      err = (e as Error).message;
    }
  }
  load();

  async function archive() {
    try {
      await send("POST", "/api/email/thread", { account: acct.id, id, action: "archive" });
      onArchived();
    } catch (e) {
      err = (e as Error).message;
    }
  }

  const last = $derived(messages?.at(-1));

  // Unsubscribe: the newest message that says how. One-click POSTs go from this browser (no-cors:
  // the request is sent, the answer can't be read), so the server never calls a sender's URL.
  const unsub = $derived(messages?.findLast((m) => m.unsub)?.unsub ?? null);
  let unsubbed = $state("");
  async function unsubscribe() {
    if (!unsub) return;
    err = "";
    try {
      if (unsub.post) {
        await fetch(unsub.post, { method: "POST", mode: "no-cors", body: new URLSearchParams({ "List-Unsubscribe": "One-Click" }) });
        unsubbed = "Unsubscribed";
      } else if (unsub.mailto) {
        const u = new URL(unsub.mailto);
        await send("POST", "/api/email/send", { account: acct.id, to: decodeURIComponent(u.pathname), cc: "",
          subject: u.searchParams.get("subject") || "unsubscribe", body: u.searchParams.get("body") || "unsubscribe" });
        unsubbed = "Unsubscribe email sent";
      } else if (unsub.link) {
        window.open(unsub.link, "_blank", "noopener,noreferrer");
        unsubbed = "Opened the unsubscribe page";
      }
    } catch (e) {
      err = (e as Error).message;
    }
  }

  // A task from this thread: subject as title, the sender as person if known, the thread linked.
  let tasked = $state("");
  async function toTask() {
    const first = messages?.[0], m = last;
    if (!first || !m) return;
    tasked = "…";
    try {
      const who = known.get(m.from.email.toLowerCase()) ?? known.get(m.from.email);
      await send("POST", "/api/tasks", {
        title: (first.subject || "(no subject)").slice(0, 300),
        people: who ? [who] : [],
        notes: `From ${fmtAddr(m.from)}, ${new Date(m.date).toLocaleString()}\n\n${m.text.trim().slice(0, 1500)}`,
        attachments: [{ name: `Email: ${first.subject || "(no subject)"}`.slice(0, 300), url: `${location.origin}/email?open=${acct.id}:${id}` }],
      });
      tasked = "Task added";
    } catch (e) {
      tasked = "";
      err = (e as Error).message;
    }
  }
  // Reply to whoever wrote last, or, if that was you, to whoever you wrote to.
  // Reply all adds everyone else on the last message (To and Cc), minus you.
  const me = (a: { email: string }) => a.email.toLowerCase() === acct.email.toLowerCase();
  const uniq = <T extends { email: string }>(xs: T[]) => xs.filter((a, i) => !me(a) && xs.findIndex((b) => b.email.toLowerCase() === a.email.toLowerCase()) === i);
  const replyTo = $derived(!last ? [] : uniq(me(last.from) ? last.to : all ? [last.from, ...last.to] : [last.from]));
  const replyCc = $derived(!last || !all ? [] : uniq(last.cc).filter((a) => !replyTo.some((t) => t.email.toLowerCase() === a.email.toLowerCase())));
  const canAll = $derived(!!last && uniq([...last.to, ...last.cc]).filter((a) => a.email.toLowerCase() !== last.from.email.toLowerCase()).length > 0);
  const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const attUrl = (m: Message, a: Message["attachments"][number]) =>
    `/api/email/attachment?account=${encodeURIComponent(acct.id)}&msg=${encodeURIComponent(m.id)}&att=${encodeURIComponent(a.id)}&name=${encodeURIComponent(a.name)}`;

  async function sendReply() {
    if (!last || (!reply.trim() && !files.length)) return;
    sending = true;
    err = "";
    try {
      const subject = /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
      await send("POST", "/api/email/send", {
        account: acct.id, to: replyTo.map(fmtAddr).join(", "), cc: replyCc.map(fmtAddr).join(", "), subject, body: reply, threadId: id,
        files: files.map(({ name, mime, data }) => ({ name, mime, data })),
        inReplyTo: last.messageId, references: `${last.references} ${last.messageId}`.trim(),
      });
      reply = "";
      files = [];
      sent = "Sent";
      await load();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      sending = false;
    }
  }

  let full = $state<Record<string, boolean>>({});

  function srcdoc(html: string, clip = false): string {
    const img = images ? "https: http: data: cid:" : "data:";
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline' https:; font-src https: data:"><base target="_blank"><style>body{margin:0;font:14px Manrope,system-ui,sans-serif;color:#191919;overflow-wrap:anywhere}img{max-width:100%;height:auto}${clip ? QUOTE_CSS : ""}</style>${html}`;
  }
</script>

<div class="tv">
  {#if messages}
    <header>
      <h2>{messages[0]?.subject || "(no subject)"}</h2>
      <span class="acct" style:--c={acct.color}>{acct.email}</span>
      <button class="btn" onclick={toTask} disabled={!!tasked} title="Make a task linked to this email">{tasked || "→ Task"}</button>
      {#if unsub}<button class="btn" onclick={unsubscribe} disabled={!!unsubbed}
        title={unsub.post ? "One-click unsubscribe" : unsub.mailto ? "Sends an unsubscribe email" : "Opens the unsubscribe page"}>{unsubbed || "Unsubscribe"}</button>{/if}
      <button class="btn" onclick={archive}>Archive</button>
    </header>
  {/if}
  {#if err}<p class="err">{err}</p>{/if}
  {#if !messages && !err}<p class="lbl pad">Loading</p>{/if}
  <div class="msgs">
    {#each messages ?? [] as m (m.id)}
      <article>
        <div class="from">
          <b>{m.from.name}</b><span class="addr">{m.from.email}</span>
          {#if m.from.email !== acct.email}<PersonChip addr={m.from} {known} {boards} {onAdded} />{/if}
          <span class="time">{when(m.date)}</span>
        </div>
        {#if m.to.length || m.cc.length}
          <div class="to lbl">to {[...m.to, ...m.cc].map((a) => a.email).join(", ")}</div>
        {/if}
        {#if m.html && showHtml[m.id] !== false}
          {@const q = hasQuote(m.html)}
          <iframe title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={srcdoc(m.html, q && !full[m.id])}></iframe>
          <div class="tools">
            {#if q}<button class="dots" title={full[m.id] ? "Hide quoted text" : "Show quoted text"} onclick={() => (full[m.id] = !full[m.id])}>•••</button>{/if}
            {#if !images}<button class="link" onclick={() => (images = true)}>Load images</button>{/if}
            {#if m.text}<button class="link" onclick={() => (showHtml[m.id] = false)}>Plain text</button>{/if}
          </div>
        {:else}
          {@const [head, quoted] = splitQuote(m.text)}
          <div class="text">{full[m.id] || !quoted ? m.text : head}</div>
          {#if quoted}<button class="dots" title={full[m.id] ? "Hide quoted text" : "Show quoted text"} onclick={() => (full[m.id] = !full[m.id])}>•••</button>{/if}
          {#if m.html}<div class="tools"><button class="link" onclick={() => (showHtml[m.id] = true)}>HTML</button></div>{/if}
        {/if}
        {#if m.attachments?.length}
          <div class="atts">
            {#each m.attachments as a (a.id)}
              <a class="att" href={attUrl(m, a)} download={a.name}>📎 {a.name} <small>{kb(a.size)}</small></a>
            {/each}
          </div>
        {/if}
      </article>
    {/each}
  </div>
  {#if last}
    <form class="reply" onsubmit={(e) => { e.preventDefault(); sendReply(); }}>
      <div class="lbl">
        {#if canAll}
          <button type="button" class="seg" class:on={!all} onclick={() => (all = false)}>Reply</button>
          <button type="button" class="seg" class:on={all} onclick={() => (all = true)}>Reply all</button>
        {/if}
        to {replyTo.map((a) => a.email).join(", ")}{#if replyCc.length} · cc {replyCc.map((a) => a.email).join(", ")}{/if} · from {acct.email}
      </div>
      <textarea rows="4" bind:value={reply} oninput={() => (sent = "")}
        onkeydown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply(); }}></textarea>
      <div class="row">
        <button class="btn dark" disabled={sending || (!reply.trim() && !files.length)}>{sending ? "Sending" : "Send"}</button>
        <Attach bind:files />
        {#if sent}<span class="lbl">{sent}</span>{/if}
      </div>
    </form>
  {/if}
</div>

<style>
  .tv { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: 1px solid var(--rule); }
  h2 { margin: 0; font-size: 16px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acct { font: 10px var(--mono); color: var(--c); border: 1px solid var(--c); border-radius: 4px; padding: 1px 5px; white-space: nowrap; }
  .msgs { flex: 1; overflow: auto; }
  article { padding: 14px 18px; border-bottom: 1px solid var(--rule); }
  .from { display: flex; align-items: center; gap: 8px; font-size: 13px; flex-wrap: wrap; }
  .addr { font: 11px var(--mono); color: #888; }
  .time { margin-left: auto; font: 11px var(--mono); color: #888; }
  .to { margin-top: 2px; text-transform: none; letter-spacing: 0; }
  .text { margin-top: 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.5; }
  .dots { font: 10px var(--ui); letter-spacing: 1px; padding: 0 7px; height: 14px; line-height: 14px; border: 0; border-radius: 7px; background: #e8e8e3; color: #555; cursor: pointer; margin-top: 6px; }
  .dots:hover { background: #dcdcd6; }
  iframe { display: block; width: 100%; height: 60vh; margin-top: 10px; border: 1px solid var(--rule); border-radius: 6px; background: #fff; }
  .tools { display: flex; gap: 12px; margin-top: 6px; }
  .link { border: 0; background: none; padding: 0; font: 11px var(--mono); color: #888; text-decoration: underline; cursor: pointer; }
  .reply { border-top: 1px solid var(--ink); padding: 10px 18px 14px; display: flex; flex-direction: column; gap: 6px; }
  .reply textarea { width: 100%; resize: vertical; font: 14px var(--ui); border: 1px solid var(--rule); border-radius: 6px; padding: 8px; background: #fff; }
  .row { display: flex; align-items: center; gap: 10px; }
  .err { color: #c4302b; font-size: 13px; padding: 0 18px; }
  .atts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .att { font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 4px; padding: 3px 7px; color: inherit; text-decoration: none; }
  .att:hover { border-color: var(--ink); }
  .att small { color: #888; }
  .seg { font: 10px var(--mono); text-transform: uppercase; border: 1px solid var(--rule); background: none; border-radius: 4px; padding: 1px 6px; cursor: pointer; color: #888; }
  .seg.on { border-color: var(--ink); color: var(--ink); }
  .pad { padding: 14px 18px; }
</style>
