<script lang="ts">
  // Picks files for an outgoing message; each is read to base64 for /api/email/send.
  export type Picked = { name: string; mime: string; data: string; size: number };
  let { files = $bindable([]) }: { files: Picked[] } = $props();
  let input: HTMLInputElement;

  const read = (f: File) =>
    new Promise<Picked>((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok({ name: f.name, mime: f.type, size: f.size, data: String(r.result).split(",")[1] ?? "" });
      r.onerror = () => bad(r.error);
      r.readAsDataURL(f);
    });

  async function pick() {
    const picked = await Promise.all([...(input.files ?? [])].map(read));
    files = [...files, ...picked];
    input.value = "";
  }
  const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
</script>

<span class="attach">
  {#each files as f, i (i)}
    <span class="chip">📎 {f.name} <small>{kb(f.size)}</small><button type="button" aria-label="Remove {f.name}" onclick={() => (files = files.filter((_, j) => j !== i))}>×</button></span>
  {/each}
  <button type="button" class="btn" onclick={() => input.click()}>Attach</button>
  <input bind:this={input} type="file" multiple hidden onchange={pick} />
</span>

<style>
  .attach { display: inline-flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chip { font: 11px var(--mono); border: 1px solid var(--rule); border-radius: 4px; padding: 2px 6px; display: inline-flex; gap: 5px; align-items: center; }
  .chip small { color: #888; }
  .chip button { border: 0; background: none; cursor: pointer; padding: 0; color: #888; }
</style>
