<script lang="ts">
  import { onMount } from "svelte";

  let { url, name, onClose }: { url: string; name: string; onClose: () => void } = $props();
  let dialog: HTMLDialogElement;
  let message = $state("Loading preview…");
  let preview = $state<{ kind: string; content: string; truncated?: boolean } | null>(null);

  onMount(() => {
    dialog.showModal();
    const controller = new AbortController();
    let objectUrl: string | undefined;

    async function load() {
      const response = await fetch(`${url}?preview`, { signal: controller.signal });
      if (response.status === 415) {
        message = "Preview unavailable for this file type.";
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const kind = blob.type === "application/pdf" ? "pdf" : blob.type.split("/")[0];
      if (kind === "text") {
        const limit = 256 * 1024;
        const bytes = new Uint8Array(await blob.slice(0, limit).arrayBuffer());
        const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
          : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
        const truncated = blob.size > limit;
        let content: string;
        try {
          content = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated });
        } catch {
          content = new TextDecoder(encoding === "utf-8" ? "windows-1252" : encoding).decode(bytes);
        }
        preview = { kind, content, truncated };
      } else if (!controller.signal.aborted && ["pdf", "image", "audio", "video"].includes(kind)) {
        objectUrl = URL.createObjectURL(blob);
        preview = { kind, content: objectUrl };
      } else {
        message = "Preview unavailable for this file type.";
      }
    }

    load().catch(() => {
      if (!controller.signal.aborted) message = "Couldn’t load this preview.";
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  });

  function mediaError() {
    message = "Your browser couldn’t play or display this file.";
    preview = null;
  }
</script>

<dialog class="paper-white" bind:this={dialog} aria-labelledby="preview-name" onclose={onClose}>
  <header>
    <h2 id="preview-name">{name}</h2>
    <div class="dialog-buttons">
      <a href="{url}?download" download>Download</a>
      <button type="button" onclick={() => dialog.close()}>Close</button>
    </div>
  </header>

  {#if preview?.kind === "text"}
    <!-- The scrollable preview needs keyboard focus. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre tabindex="0" aria-label="File contents">{preview.content}</pre>
    {#if preview.truncated}<p>Showing the first 256 KiB. Download to read the rest.</p>{/if}
  {:else if preview?.kind === "image"}
    <img src={preview.content} alt={name} onerror={mediaError} />
  {:else if preview?.kind === "audio"}
    <audio src={preview.content} controls aria-label={name} onerror={mediaError}></audio>
  {:else if preview?.kind === "video"}
    <!-- Captions, when included, come from the uploaded file. -->
    <!-- svelte-ignore a11y_media_has_caption -->
    <video src={preview.content} controls aria-label={name} onerror={mediaError}></video>
  {:else if preview?.kind === "pdf"}
    <iframe src={preview.content} title={name}></iframe>
  {:else}
    <p role="status">{message}</p>
  {/if}
</dialog>

<style>
  dialog {
    width: min(860px, calc(100% - 24px));
    max-height: calc(100dvh - 24px);
    padding: 16px;
    border: 0;
    border-radius: 8px;
    color: #2a2320;
    user-select: text;
  }
  dialog::backdrop { background: rgb(20 12 5 / 65%); }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
  h2 { min-width: 0; margin: 0; font-size: 1rem; overflow-wrap: anywhere; }
  .dialog-buttons { margin: 0; align-items: center; }
  a { color: inherit; font-weight: 600; }
  pre {
    max-height: 65dvh;
    overflow: auto;
    margin: 0;
    padding: 12px;
    background: rgb(0 0 0 / 5%);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  iframe { display: block; width: 100%; height: 70dvh; border: 0; }
  img, video { display: block; max-width: 100%; max-height: 70dvh; margin: auto; }
  audio { display: block; width: 100%; }
</style>
