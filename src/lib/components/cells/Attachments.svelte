<script lang="ts">
  import type { TaskAttachment } from "#lib/sheets";
  import { fileHref, short } from "./meta";

  // A task's attachments: files uploaded to its board, pasted links, and the
  // read-only links Google Tasks attached (marked G; sync owns those).
  let { value, uploadBoard, onchange }: { value: TaskAttachment[]; uploadBoard?: string | null; onchange: (v: TaskAttachment[]) => void } = $props();
  let busy = $state(false);
  let err = $state("");

  const href = (a: TaskAttachment) => a.url ?? (a.fileId ? fileHref({ name: a.name, boardId: a.boardId, fileId: a.fileId }) : null);

  async function upload(f: File | undefined) {
    if (!f || !uploadBoard) return;
    busy = true;
    err = "";
    try {
      const fd = new FormData();
      fd.append("file", f);
      const res = await fetch(`/api/files?board=${encodeURIComponent(uploadBoard)}`, { method: "POST", body: fd });
      if (!res.ok) throw new Error(res.status === 413 ? "Too large" : "Upload failed");
      const meta = (await res.json()) as { id: string; name: string };
      onchange([...value, { name: meta.name, boardId: uploadBoard, fileId: meta.id }]);
    } catch (e) {
      err = e instanceof Error ? e.message : "Upload failed";
    } finally {
      busy = false;
    }
  }

  function addLink() {
    const url = prompt("Link")?.trim();
    if (!url) return;
    const full = /^(https?:|mailto:)/i.test(url) ? url : `https://${url}`;
    let name = full;
    try { name = new URL(full).hostname.replace(/^www\./, ""); } catch { return void (err = "Not a link"); }
    onchange([...value, { name, url: full }]);
  }
</script>

<div class="att">
  {#each value as a, i (i)}
    {@const h = href(a)}
    <span class="cc" class:g={a.from === "google"} title={a.from === "google" ? "From Google Tasks" : a.name}>
      {#if h}<a href={h} target="_blank" rel="noopener noreferrer">{a.fileId ? "⎙" : "↗"} {short(a.name, 22)}</a>{:else}{short(a.name, 22)}{/if}
      {#if a.from !== "google"}<button class="rm" title="Remove" onclick={() => onchange(value.filter((_, j) => j !== i))}>×</button>{/if}
    </span>
  {/each}
  {#if uploadBoard}<label class="add" title="Attach a file">{busy ? "…" : "＋file"}<input type="file" hidden disabled={busy} onchange={(e) => upload(e.currentTarget.files?.[0])} /></label>{/if}
  <button class="add" title="Attach a link" onclick={addLink}>＋link</button>
  {#if err}<span class="err">{err}</span>{/if}
</div>

<style>
  .att { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; min-width: 130px; }
  .cc { display: inline-flex; align-items: center; gap: 3px; font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 4px; padding: 0 5px; background: #fff; white-space: nowrap; }
  .cc a { color: inherit; text-decoration: none; }
  .cc a:hover { text-decoration: underline; }
  .cc.g { border-color: #b9cdf3; background: #f1f5fd; }
  .cc.g::after { content: "G"; font-size: 9px; color: #2f6fdf; }
  .rm { border: 0; background: none; padding: 0; color: #888; cursor: pointer; }
  .add { font: 10px var(--mono); color: #aaa; border: 0; background: none; padding: 0 2px; cursor: pointer; }
  .add:hover { color: var(--ink); }
  .err { color: #c4302b; font: 10px var(--mono); }
</style>
