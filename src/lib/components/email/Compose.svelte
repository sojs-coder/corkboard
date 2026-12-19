<script lang="ts">
  import { send } from "../api";
  import type { Acct } from "./types";
  import Attach, { type Picked } from "./Attach.svelte";

  let { accounts, onClose }: { accounts: Acct[]; onClose: (sent: boolean) => void } = $props();

  // svelte-ignore state_referenced_locally
  let from = $state(accounts[0]?.id ?? "");
  let to = $state("");
  let cc = $state("");
  let subject = $state("");
  let body = $state("");
  let files = $state<Picked[]>([]);
  let sending = $state(false);
  let err = $state("");

  async function go() {
    sending = true;
    err = "";
    try {
      await send("POST", "/api/email/send", { account: from, to, cc, subject, body, files: files.map(({ name, mime, data }) => ({ name, mime, data })) });
      onClose(true);
    } catch (e) {
      err = (e as Error).message;
    } finally {
      sending = false;
    }
  }
</script>

<form class="compose" onsubmit={(e) => { e.preventDefault(); go(); }}>
  <header><h2>New message</h2><button type="button" class="btn" onclick={() => onClose(false)}>Discard</button></header>
  <label><span class="lbl">From</span>
    <select bind:value={from}>{#each accounts as a (a.id)}<option value={a.id}>{a.email}</option>{/each}</select>
  </label>
  <label><span class="lbl">To</span><input bind:value={to} required /></label>
  <label><span class="lbl">Cc</span><input bind:value={cc} /></label>
  <label><span class="lbl">Subject</span><input bind:value={subject} /></label>
  <textarea bind:value={body} onkeydown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go(); }}></textarea>
  <div class="row">
    <button class="btn dark" disabled={sending || !to.trim()}>{sending ? "Sending" : "Send"}</button>
    <Attach bind:files />
    {#if err}<span class="err">{err}</span>{/if}
  </div>
</form>

<style>
  .compose { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  header { display: flex; align-items: center; padding: 12px 18px; border-bottom: 1px solid var(--rule); }
  h2 { margin: 0; font-size: 16px; flex: 1; }
  label { display: grid; grid-template-columns: 64px 1fr; align-items: center; border-bottom: 1px solid var(--rule); padding: 0 18px; }
  input, select { border: 0; background: none; font: 14px var(--ui); padding: 9px 0; outline: none; }
  textarea { flex: 1; border: 0; resize: none; padding: 14px 18px; font: 14px/1.5 var(--ui); outline: none; background: none; }
  .row { display: flex; align-items: center; gap: 10px; padding: 10px 18px 14px; border-top: 1px solid var(--ink); }
  .err { color: #c4302b; font-size: 13px; }
</style>
