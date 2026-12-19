<script lang="ts">
  import { send } from "../api";
  import PersonChip from "./PersonChip.svelte";
  import { type Acct, type BoardRef, type Message, fmtAddr, when } from "./types";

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
  // Reply to whoever wrote last, or, if that was you, to whoever you wrote to.
  const replyTo = $derived(!last ? [] : last.from.email === acct.email ? last.to : [last.from]);

  async function sendReply() {
    if (!last || !reply.trim()) return;
    sending = true;
    err = "";
    try {
      const subject = /^re:/i.test(last.subject) ? last.subject : `Re: ${last.subject}`;
      await send("POST", "/api/email/send", {
        account: acct.id, to: replyTo.map(fmtAddr).join(", "), subject, body: reply, threadId: id,
        inReplyTo: last.messageId, references: `${last.references} ${last.messageId}`.trim(),
      });
      reply = "";
      sent = "Sent";
      await load();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      sending = false;
    }
  }

  function srcdoc(html: string): string {
    const img = images ? "https: http: data: cid:" : "data:";
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline' https:; font-src https: data:"><base target="_blank"><style>body{margin:0;font:14px Manrope,system-ui,sans-serif;color:#191919;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>${html}`;
  }
</script>

<div class="tv">
  {#if messages}
    <header>
      <h2>{messages[0]?.subject || "(no subject)"}</h2>
      <span class="acct" style:--c={acct.color}>{acct.email}</span>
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
        {#if m.html && (showHtml[m.id] || !m.text)}
          <iframe title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={srcdoc(m.html)}></iframe>
          <div class="tools">
            {#if !images}<button class="link" onclick={() => (images = true)}>Load images</button>{/if}
            {#if m.text}<button class="link" onclick={() => (showHtml[m.id] = false)}>Plain text</button>{/if}
          </div>
        {:else}
          <div class="text">{m.text}</div>
          {#if m.html}<div class="tools"><button class="link" onclick={() => (showHtml[m.id] = true)}>HTML</button></div>{/if}
        {/if}
      </article>
    {/each}
  </div>
  {#if last}
    <form class="reply" onsubmit={(e) => { e.preventDefault(); sendReply(); }}>
      <div class="lbl">Reply to {replyTo.map((a) => a.email).join(", ")} · from {acct.email}</div>
      <textarea rows="4" bind:value={reply} oninput={() => (sent = "")}
        onkeydown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply(); }}></textarea>
      <div class="row">
        <button class="btn dark" disabled={sending || !reply.trim()}>{sending ? "Sending" : "Send"}</button>
        {#if sent}<span class="lbl">{sent}</span>{/if}
      </div>
    </form>
  {/if}
</div>

<style>
  .tv { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header { display: flex; align-items: center; gap: 10px; padding: 12px 18px; border-bottom: 1px solid var(--rule); }
  h2 { margin: 0; font-size: 16px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .acct { font: 10px var(--mono); color: var(--c); border: 1px solid var(--c); border-radius: 4px; padding: 1px 5px; white-space: nowrap; }
  .msgs { flex: 1; overflow: auto; }
  article { padding: 14px 18px; border-bottom: 1px solid var(--rule); }
  .from { display: flex; align-items: center; gap: 8px; font-size: 13px; flex-wrap: wrap; }
  .addr { font: 11px var(--mono); color: #888; }
  .time { margin-left: auto; font: 11px var(--mono); color: #888; }
  .to { margin-top: 2px; text-transform: none; letter-spacing: 0; }
  .text { margin-top: 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.5; }
  iframe { display: block; width: 100%; height: 60vh; margin-top: 10px; border: 1px solid var(--rule); border-radius: 6px; background: #fff; }
  .tools { display: flex; gap: 12px; margin-top: 6px; }
  .link { border: 0; background: none; padding: 0; font: 11px var(--mono); color: #888; text-decoration: underline; cursor: pointer; }
  .reply { border-top: 1px solid var(--ink); padding: 10px 18px 14px; display: flex; flex-direction: column; gap: 6px; }
  .reply textarea { width: 100%; resize: vertical; font: 14px var(--ui); border: 1px solid var(--rule); border-radius: 6px; padding: 8px; background: #fff; }
  .row { display: flex; align-items: center; gap: 10px; }
  .err { color: #c4302b; font-size: 13px; padding: 0 18px; }
  .pad { padding: 14px 18px; }
</style>
