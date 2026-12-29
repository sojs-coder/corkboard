<script lang="ts">
  import createDOMPurify from "dompurify";
  import { onMount, tick } from "svelte";
  import { send } from "../api";
  import PersonChip from "./PersonChip.svelte";
  import Attach, { type Picked } from "./Attach.svelte";
  import { type Acct, type BoardRef, type Message, QUOTE_CSS, fmtAddr, hasQuote, splitQuote, when } from "./types";

  let { acct, id, known, boards, onRead, onArchived, onAdded, onBack }: {
    acct: Acct; id: string; known: Map<string, string>; boards: BoardRef[];
    onBack: () => void; onRead: () => void; onArchived: () => void; onAdded: (email: string, name: string) => void;
  } = $props();

  let messages = $state<Message[] | null>(null);
  let err = $state("");
  let showHtml = $state<Record<string, boolean>>({});
  let images = $state<Record<string, boolean>>({});
  let replyOpen = $state(false);
  let replyField = $state<HTMLTextAreaElement>();
  let canRender = $state(false);
  onMount(() => { canRender = true; });
  async function composeReply() {
    replyOpen = true;
    await tick();
    replyField?.focus();
  }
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
  const attUrl = (m: Message, a: Message["attachments"][number], preview = false) => {
    const q = new URLSearchParams({ account: acct.id, msg: m.id, att: a.id, name: a.name });
    if (a.inlinePart) q.set("part", "1");
    if (preview) q.set("preview", "1");
    return `/api/email/attachment?${q}`;
  };
  const raster = (a: Message["attachments"][number]) => /^image\/(jpeg|png|gif|webp|avif)$/i.test(a.mime);
  const saved = (m: Message) => known.has(m.from.email.toLowerCase());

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
      replyOpen = false;
      await load();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      sending = false;
    }
  }

  let full = $state<Record<string, boolean>>({});

  let purifier: ReturnType<typeof createDOMPurify>;
  const decodeCid = (src: string) => {
    const raw = src.slice(4);
    try { return decodeURIComponent(raw); } catch { return raw; }
  };

  function referencedCids(html: string) {
    const ids = new Set<string>();
    if (!canRender || !html) return ids;
    const inert = document.createElement("template");
    inert.innerHTML = html;
    for (const img of inert.content.querySelectorAll("img[src]")) {
      const src = img.getAttribute("src") ?? "";
      if (/^cid:/i.test(src)) ids.add(decodeCid(src));
    }
    return ids;
  }

  function srcdoc(m: Message, clip: boolean, showRemote: boolean, showEmbedded: boolean): string {
    if (!canRender) return "";
    // Keep the sanitized document's styles. The frame cannot run scripts;
    // the parent only reads height, and network access is restricted by CSP.
    if (!purifier) {
      purifier = createDOMPurify(window);
      purifier.addHook("uponSanitizeAttribute", (node, attr) => {
        if (node.nodeName === "IMG" && attr.attrName === "src" && /^cid:/i.test(attr.attrValue)) {
          node.setAttribute("data-cb-cid", decodeCid(attr.attrValue));
          attr.keepAttr = false;
        }
      });
    }
    const clean = purifier.sanitize(m.html, {
      WHOLE_DOCUMENT: true, RETURN_DOM: true, USE_PROFILES: { html: true },
      FORBID_TAGS: ["base", "form", "input", "button", "meta", "link", "iframe", "audio", "video"],
      FORBID_ATTR: ["srcset", "ping", "autofocus"],
    });
    if (!(clean instanceof HTMLElement)) return "";
    for (const img of clean.querySelectorAll("img")) {
      const cid = img.getAttribute("data-cb-cid");
      img.removeAttribute("data-cb-cid");
      const src = img.getAttribute("src") ?? "";
      if (cid) {
        const part = showEmbedded ? m.attachments.find((a) => a.cid === cid && raster(a)) : undefined;
        if (part) img.setAttribute("src", attUrl(m, part, true)); else img.remove();
      } else if (!(showEmbedded && /^data:image\/(jpeg|png|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(src) && src.length <= 2_000_000)
          && !(showRemote && /^https:\/\//i.test(src))) {
        img.remove();
      }
      img.setAttribute("referrerpolicy", "no-referrer");
    }
    for (const link of clean.querySelectorAll("a[href]")) {
      if (!/^(https?:|mailto:)/i.test(link.getAttribute("href") ?? "")) link.removeAttribute("href");
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
    const preview = showEmbedded ? `${location.origin}/api/email/attachment` : "";
    const allowed = [preview, showEmbedded && "data:", showRemote && "https:"].filter(Boolean).join(" ") || "'none'";
    const trusted = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${allowed}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>html{overflow-x:auto;overflow-y:hidden}body{display:flow-root;margin:0;font:15px/1.55 system-ui,sans-serif;color:#191919;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>`;
    const head = clean.querySelector("head");
    const body = clean.querySelector("body");
    if (!head || !body) return "";
    head.insertAdjacentHTML("afterbegin", trusted);
    // Measure content, not the frame's own height. A full-height email root
    // otherwise feeds the frame its previous height plus a scrollbar allowance.
    // Viewport-height units would size content from the frame, which is sized from the content.
    const noVh = (css: string) => css.replace(/(?<![\w.-])\d*\.?\d+(?:[dsl]?vh|vmin|vmax|[dsl]?vb)\b/gi, "auto");
    for (const el of clean.querySelectorAll("style")) el.textContent = noVh(el.textContent ?? "");
    for (const el of clean.querySelectorAll("[style]")) el.setAttribute("style", noVh(el.getAttribute("style") ?? ""));
    const intrinsicHeight = { height: "auto", "min-height": "0", "max-height": "none" };
    const rootRules = Object.entries(intrinsicHeight).map(([prop, value]) => `${prop}:${value}!important`).join(";");
    head.insertAdjacentHTML("beforeend", `<style>html,body{${rootRules}}</style>`);
    for (const root of [clean, body]) {
      for (const [prop, value] of Object.entries(intrinsicHeight)) root.style.setProperty(prop, value, "important");
    }
    if (clip) head.insertAdjacentHTML("beforeend", `<style>${QUOTE_CSS}</style>`);
    return `<!doctype html>${clean.outerHTML}`;
  }

  function fitFrame(node: HTMLIFrameElement) {
    let observer: ResizeObserver | undefined;
    function measure() {
      observer?.disconnect();
      const body = node.contentDocument?.body;
      if (!body) return;
      const update = () => {
        const wide = body.scrollWidth > body.clientWidth;
        node.style.height = `${Math.max(24, body.scrollHeight) + (wide ? 18 : 0)}px`;
      };
      observer = new ResizeObserver(update);
      observer.observe(body);
      update();
    }
    node.addEventListener("load", measure);
    return { destroy() { node.removeEventListener("load", measure); observer?.disconnect(); } };
  }
</script>

<div class="tv">
  {#if messages}
    <header>
      <button class="icon back" type="button" onclick={onBack} aria-label="Back to Inbox" title="Back to Inbox"><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6" /></svg></button>
      <h2>{messages[0]?.subject || "(no subject)"}</h2>
      <span class="acct" style:--c={acct.color}>{acct.email}</span>
      <button class="btn action" onclick={toTask} disabled={!!tasked} aria-label="Make a task linked to this email" title="Make a task linked to this email"><span>{tasked || "→ Task"}</span><svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg></button>
      {#if unsub}<button class="btn" onclick={unsubscribe} disabled={!!unsubbed}
        title={unsub.post ? "One-click unsubscribe" : unsub.mailto ? "Sends an unsubscribe email" : "Opens the unsubscribe page"}>{unsubbed || "Unsubscribe"}</button>{/if}
      <button class="btn action" onclick={archive} aria-label="Archive" title="Archive"><span>Archive</span><svg viewBox="0 0 24 24"><path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4" /></svg></button>
    </header>
  {:else}
    <header class="loading-bar"><button class="icon back" type="button" onclick={onBack} aria-label="Back to Inbox">‹ Inbox</button></header>
  {/if}
  {#if err}<p class="err">{err}</p>{/if}
  {#if !messages && !err}<p class="lbl pad">Loading</p>{/if}
  <div class="msgs">
    {#if messages}<h2 class="mobile-subject">{messages[0]?.subject || "(no subject)"}</h2>{/if}
    {#each messages ?? [] as m (m.id)}
      {@const embedded = m.html && showHtml[m.id] !== false ? referencedCids(m.html) : new Set<string>()}
      <article>
        <div class="from">
          <b>{m.from.name}</b><span class="addr">{m.from.email}</span>
          {#if m.from.email !== acct.email}<div class="desktop-contact"><PersonChip addr={m.from} {known} {boards} {onAdded} /></div>{/if}
          <span class="time">{when(m.date)}</span>
        </div>
        {#if m.to.length || m.cc.length}<div class="to lbl desktop-to">to {[...m.to, ...m.cc].map((a) => a.email).join(", ")}</div>{/if}
        <details class="details">
          <summary>Details</summary>
          <div class="to lbl">From: {m.from.email}<br />To: {m.to.map((a) => a.email).join(", ")}{#if m.cc.length}<br />Cc: {m.cc.map((a) => a.email).join(", ")}{/if}<br />Inbox: {acct.email}</div>
          {#if m.from.email !== acct.email}<PersonChip addr={m.from} {known} {boards} {onAdded} />{/if}
        </details>
        {#if m.html && showHtml[m.id] !== false}
          {@const q = hasQuote(m.html)}
          <iframe title="Message" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" use:fitFrame srcdoc={srcdoc(m, q && !full[m.id], !!images[m.id], saved(m) || !!images[m.id])}></iframe>
          <div class="tools">
            {#if q}<button class="dots" aria-label={full[m.id] ? "Hide quoted text" : "Show quoted text"} onclick={() => (full[m.id] = !full[m.id])}>•••</button>{/if}
            {#if !images[m.id]}<button class="link" onclick={() => (images[m.id] = true)}>Load images</button>{/if}
            {#if m.text}<button class="link" onclick={() => (showHtml[m.id] = false)}>Plain text</button>{/if}
          </div>
        {:else}
          {@const [head, quoted] = splitQuote(m.text)}
          <div class="text">{full[m.id] || !quoted ? m.text : head}</div>
          {#if quoted}<button class="dots" title={full[m.id] ? "Hide quoted text" : "Show quoted text"} onclick={() => (full[m.id] = !full[m.id])}>•••</button>{/if}
          {#if m.html}<div class="tools"><button class="link" onclick={() => (showHtml[m.id] = true)}>HTML</button></div>{/if}
        {/if}
        {#if !images[m.id] && (!m.html || showHtml[m.id] === false) && !saved(m) && m.attachments.some(raster)}
          <div class="tools"><button class="link" onclick={() => (images[m.id] = true)}>Load images</button></div>
        {/if}
        {#if m.attachments?.length}
          <div class="atts">
            {#each m.attachments as a (a.id)}
              {#if !a.cid || !embedded.has(a.cid)}
                <a class="att" class:photo={raster(a) && (saved(m) || images[m.id])} href={attUrl(m, a)} download={a.name}>
                  {#if raster(a) && (saved(m) || images[m.id])}<img src={attUrl(m, a, true)} alt="" loading="lazy" decoding="async" onerror={(e) => (e.currentTarget.setAttribute("hidden", ""))} />{/if}
                  <span>{a.name} <small>{kb(a.size)}</small></span>
                </a>
              {/if}
            {/each}
          </div>
        {/if}
      </article>
    {/each}
  </div>
  {#if last}
    <div class="quick-reply" class:open={replyOpen}>
      <button type="button" onclick={composeReply}>{sent || (reply ? "Continue reply" : `Reply to ${replyTo[0]?.name || replyTo[0]?.email || "sender"}`)}</button>
    </div>
    <form class="reply" class:open={replyOpen} onsubmit={(e) => { e.preventDefault(); sendReply(); }}>
      <div class="lbl">
        {#if canAll}
          <button type="button" class="seg" class:on={!all} onclick={() => (all = false)}>Reply</button>
          <button type="button" class="seg" class:on={all} onclick={() => (all = true)}>Reply all</button>
        {/if}
        to {replyTo.map((a) => a.email).join(", ")}{#if replyCc.length} · cc {replyCc.map((a) => a.email).join(", ")}{/if} · from {acct.email}
      </div>
      <textarea rows="4" aria-label="Reply" bind:this={replyField} bind:value={reply} oninput={() => (sent = "")}
        onkeydown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply(); }}></textarea>
      <div class="row">
        <button class="btn dark" disabled={sending || (!reply.trim() && !files.length)}>{sending ? "Sending" : "Send"}</button>
        <Attach bind:files />
        <button type="button" class="btn collapse" onclick={() => (replyOpen = false)}>Minimize</button>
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
  iframe { display: block; width: 100%; height: 24px; margin-top: 10px; border: 1px solid var(--rule); border-radius: 6px; background: #fff; }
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
  .details { display: none; margin-top: 4px; font: 11px var(--mono); color: #666; }
  .details summary { cursor: pointer; width: fit-content; }
  .loading-bar, .back, .action svg, .quick-reply, .collapse, .mobile-subject { display: none; }
  .atts:empty { display: none; }
  .att.photo { width: min(100%, 430px); padding: 0; overflow: hidden; }
  .photo img { display: block; width: 100%; height: auto; max-height: 300px; object-fit: contain; background: #efefeb; }
  .photo img:global([hidden]) { display: none; }
  .photo span { display: block; padding: 5px 8px; }
  @media (max-width: 720px) {
    header { flex-wrap: nowrap; height: calc(48px + env(safe-area-inset-top)); padding: env(safe-area-inset-top) 6px 0; border: 0; gap: 3px; }
    header h2, header .acct, .addr, .desktop-contact, .desktop-to { display: none; }
    .details { display: block; }
    iframe { border: 0; border-radius: 0; background: transparent; }
    .mobile-subject { display: block; white-space: normal; padding: 6px 20px 0; font-size: 19px; }
    .loading-bar { display: flex; }
    .back, .action { display: grid; place-items: center; border: 0; background: none; color: var(--ink); width: 44px; height: 44px; flex: none; padding: 0; cursor: pointer; }
    .back { margin-right: auto; }
    .loading-bar .back { width: auto; padding: 0 12px; }
    .action span { display: none; }
    .action:disabled { opacity: .4; }
    .back svg, .action svg { display: block; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
    article { padding: 12px 20px 16px; }
    .text { font-size: 15px; }
    .reply:not(.open), .quick-reply.open { display: none; }
    .quick-reply { display: block; padding: 8px 14px calc(10px + env(safe-area-inset-bottom)); }
    .quick-reply button { min-height: 44px; width: 100%; text-align: left; padding: 0 15px; border: 0; border-radius: 24px; background: #efefeb; color: #555; font: 14px var(--ui); cursor: pointer; }
    .reply.open { max-height: 55%; overflow: auto; padding-bottom: calc(10px + env(safe-area-inset-bottom)); }
    .reply textarea { min-height: 72px; font-size: 16px; }
    .collapse { display: inline-block; margin-left: auto; }
  }
</style>
