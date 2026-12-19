<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { CONTACT_FIELDS, MAX_CONTACT_FIELDS, type Contact, type Item } from "#lib/types";
  import { MAX_TEXT } from "#lib/validate";

  let { item, onSave, onCancel }: {
    item: Item;
    onSave: (name: string, contact: Contact) => void;
    onCancel: () => void;
  } = $props();

  let dialog: HTMLDialogElement;
  let name = $state(untrack(() => item.text));
  let contact = $state<Contact>(untrack(() => ({
    email: "", phone: "", company: "", role: "", website: "", description: "",
    ...item.contact,
    custom: item.contact?.custom.map((field) => ({ ...field })) ?? [],
  })));

  onMount(() => dialog.showModal());

  const cancel = () => {
    dialog.close();
    onCancel();
  };
</script>

<dialog class="paper-white" bind:this={dialog} aria-labelledby="contact-title" oncancel={(e) => {
  e.preventDefault();
  cancel();
}}>
  <form onsubmit={(e) => {
    e.preventDefault();
    if (!name.trim()) return;
    dialog.close();
    onSave(name.trim(), $state.snapshot(contact));
  }}>
    <h2 id="contact-title">Contact details</h2>
    <label>Name <input bind:value={name} maxlength={160} required /></label>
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
          <button type="button" aria-label="Remove custom field {index + 1}" onclick={() => contact.custom.splice(index, 1)}>Remove</button>
        </div>
      {/each}
      <button type="button" disabled={contact.custom.length >= MAX_CONTACT_FIELDS} onclick={() => contact.custom.push({ label: "", value: "" })}>Add custom field</button>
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
    padding: 20px;
    border: 0;
    border-radius: 8px;
    color: #2a2320;
  }
  dialog::backdrop { background: rgb(20 12 5 / 65%); }
  h2 { margin: 0 0 12px; font: 22px var(--type); }
  label { display: grid; gap: 4px; min-width: 0; margin-bottom: 10px; font-size: 14px; }
  input, textarea { width: 100%; padding: 7px 8px; border: 1px solid #b8a89a; border-radius: 5px; font: inherit; }
  textarea { resize: vertical; }
  .contact-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); gap: 0 12px; }
  fieldset { min-width: 0; border: 1px solid #b8a89a; border-radius: 5px; }
  .custom-field { display: grid; grid-template-columns: 1fr 1.5fr auto; align-items: end; gap: 8px; margin-bottom: 8px; }
  .custom-field label { margin: 0; }
  fieldset button { padding: 6px 8px; border: 1px solid #b8a89a; border-radius: 5px; background: #f7eee1; color: inherit; }
</style>
