<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { CONTACT_FIELDS, MAX_CONTACT_FIELDS, type Contact, type Item } from "#lib/types";
  import { MAX_TEXT } from "#lib/validate";
  import { contactKey, mergeContacts } from "#lib/contacts";

  let { item, boardId, onSave, onCancel }: {
    item: Item;
    /** Set in accounts mode: the same person is then shared across the account's boards. */
    boardId?: string;
    onSave: (name: string, contact: Contact) => void;
    onCancel: () => void;
  } = $props();

  type Copy = { boardId: string; boardName: string; itemId: string };
  let people = $state<{ name: string; boards: string[] }[]>([]);
  let elsewhere = $state<Copy[]>([]);
  let shared = $state(false); // the contacts API answered: save to every copy

  /** Folds in what other copies of this person already know. */
  async function lookUp(who: string) {
    if (!boardId || !who.trim()) return void (elsewhere = []);
    const res = await fetch(`/api/contacts?name=${encodeURIComponent(who)}`).catch(() => null);
    if (!res?.ok) return;
    const { copies, merged } = (await res.json()) as { copies: Copy[]; merged: Contact | null };
    shared = true;
    elsewhere = copies.filter((c) => !(c.boardId === boardId && c.itemId === item.id));
    if (merged && elsewhere.length) contact = mergeContacts([$state.snapshot(contact), merged]);
  }

  let looked = untrack(() => contactKey(item.text));
  const nameChanged = () => {
    if (contactKey(name) === looked) return;
    looked = contactKey(name);
    lookUp(name);
  };

  const boardNames = $derived([...new Set(elsewhere.map((c) => (c.boardId === boardId ? "this board" : c.boardName)))]);

  let dialog: HTMLDialogElement;
  let name = $state(untrack(() => item.text));
  let contact = $state<Contact>(untrack(() => ({
    email: "", phone: "", company: "", role: "", website: "", description: "",
    ...item.contact,
    custom: item.contact?.custom.map((field) => ({ ...field })) ?? [],
  })));

  onMount(() => {
    dialog.showModal();
    if (!boardId) return;
    lookUp(item.text);
    fetch("/api/contacts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && (people = d.people))
      .catch(() => {});
  });

  const cancel = () => {
    dialog.close();
    onCancel();
  };
</script>

<dialog bind:this={dialog} aria-labelledby="contact-title" oncancel={(e) => {
  e.preventDefault();
  cancel();
}}>
  <form onsubmit={(e) => {
    e.preventDefault();
    if (!name.trim()) return;
    dialog.close();
    const saved = $state.snapshot(contact);
    onSave(name.trim(), saved);
    // Every other copy of this person gets the same details.
    if (shared)
      fetch("/api/contacts", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), contact: saved }),
      }).catch(() => {});
  }}>
    <h2 id="contact-title">Contact details</h2>
    <label>Name <input class="contact-name-input" bind:value={name} maxlength={160} required list="contact-people" autocomplete="off" onchange={nameChanged} /></label>
    <datalist id="contact-people">
      {#each people as p (p.name)}<option value={p.name}>{p.boards.join(", ")}</option>{/each}
    </datalist>
    {#if elsewhere.length}
      <p class="elsewhere">Also on {boardNames.join(", ")}. Their details are combined here, and saving updates every copy.</p>
    {/if}
    <div class="contact-fields">
      {#each CONTACT_FIELDS as [key, label, max] (key)}
        <label>
          {label}
          <input type={key === "email" ? "email" : key === "phone" ? "tel" : "text"} bind:value={contact[key]} maxlength={max} />
        </label>
      {/each}
    </div>
    <label>Description <textarea bind:value={contact.description} rows={3} maxlength={MAX_TEXT}></textarea></label>
    <fieldset>
      <legend>Custom fields</legend>
      {#each contact.custom as field, index}
        <div class="custom-field">
          <label>Field name <input bind:value={field.label} maxlength={80} required /></label>
          <label>Value <input bind:value={field.value} maxlength={500} /></label>
          <button type="button" class="remove" aria-label="Remove custom field {index + 1}" onclick={() => contact.custom.splice(index, 1)}>×</button>
        </div>
      {/each}
      <button type="button" disabled={contact.custom.length >= MAX_CONTACT_FIELDS} onclick={() => contact.custom.push({ label: "", value: "" })}>+ Add field</button>
    </fieldset>
    <div class="dialog-buttons">
      <button type="button" onclick={cancel}>Cancel</button>
      <button type="submit" class="primary" disabled={!name.trim()}>Save</button>
    </div>
  </form>
</dialog>

<style>
  dialog {
    width: min(540px, calc(100% - 24px));
    max-height: calc(100dvh - 24px);
    padding: 28px;
    border: 0;
    background: var(--panel);
    box-shadow: 0 20px 80px #0003;
    color: var(--ink);
    font: 15px var(--ui);
  }
  dialog::backdrop { background: #1c1c1a55; }
  h2 { margin: 0 0 18px; font: 10px var(--mono); text-transform: uppercase; letter-spacing: 0.04em; color: #888; }
  label {
    display: grid;
    gap: 2px;
    min-width: 0;
    margin-bottom: 14px;
    font: 10px var(--mono);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #888;
  }
  input, textarea {
    width: 100%;
    padding: 8px 0;
    border: 0;
    border-bottom: 1px solid var(--rule);
    border-radius: 0;
    background: transparent;
    font: 15px/1.45 var(--ui);
    color: var(--ink);
    text-transform: none;
    letter-spacing: normal;
    outline: none;
  }
  input:focus, textarea:focus { border-bottom-color: var(--ink); }
  .contact-name-input { font-size: 20px; font-weight: 600; }
  .elsewhere { margin: -6px 0 16px; padding-left: 10px; border-left: 2px solid #1c1c1a; font: 13px var(--ui); color: #555; }
  textarea { resize: vertical; }
  .contact-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 0 24px; }
  fieldset { min-width: 0; margin: 6px 0 0; padding: 0; border: 0; }
  legend { padding: 0; margin-bottom: 8px; font: 10px var(--mono); text-transform: uppercase; letter-spacing: 0.04em; color: #888; }
  .custom-field { display: grid; grid-template-columns: 1fr 1.5fr auto; align-items: end; gap: 16px; }
  .custom-field label { margin: 0 0 8px; }
  fieldset button { padding: 8px 0; border: 0; background: none; font: 15px var(--ui); color: #aaa; cursor: pointer; }
  fieldset button.remove { font-size: 20px; padding: 6px 4px 10px; }
  fieldset button:disabled { opacity: 0.4; }
</style>
