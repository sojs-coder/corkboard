<script lang="ts">
  import { onMount, tick } from "svelte";
  import { todoParts } from "./text";
  import { NOTE_COLORS, type Item, type NoteColor } from "#lib/types";

  export type TaskChanges = { update: { id: string; title: string; status?: "todo" | "done" }[]; remove: string[] };

  const LABEL: Record<Item["kind"], string> = {
    note: "Note",
    card: "Card (first line is the title)",
    photo: "Caption",
    file: "Label",
    todo: "To-do list",
    link: "Link (the web address, and a title if you like)",
    contact: "Contact",
    sessions: "Sessions",
  };

  let {
    item,
    cardTasks = [],
    onSave,
    onCancel,
  }: {
    item: Item;
    /** A to-do card's tasks (its list): shown as rows, changes come back in onSave's second argument. */
    cardTasks?: { id: string; title: string; status: string }[];
    onSave: (patch: Partial<Item>, changes?: TaskChanges) => void;
    onCancel: () => void;
  } = $props();

  // Seeded once from the item, like the React useState initialisers.
  // svelte-ignore state_referenced_locally
  let text = $state(item.text);
  // svelte-ignore state_referenced_locally
  let color = $state<NoteColor>(item.color);
  let ref: HTMLTextAreaElement | undefined = $state();

  // To-do cards get a title and one row per task instead of raw text.
  // svelte-ignore state_referenced_locally
  const isTodo = item.kind === "todo";
  // svelte-ignore state_referenced_locally
  const parsed = todoParts(item.text);
  let title = $state(parsed.title === "To do" && !parsed.tasks.length ? "" : parsed.title);
  type Row = { id?: string; text: string; done: boolean };
  // svelte-ignore state_referenced_locally
  const before = new Map(cardTasks.map((t) => [t.id, t]));
  const seeded: Row[] = [
    // svelte-ignore state_referenced_locally
    ...cardTasks.map((t) => ({ id: t.id, text: t.title, done: t.status === "done" })),
    ...parsed.tasks.map((t) => ({ text: t.text, done: t.done })),
  ];
  let tasks = $state<Row[]>(seeded.length ? seeded : [{ text: "", done: false }]);
  let taskList: HTMLUListElement | undefined = $state();

  const focusTask = async (i: number) => {
    await tick();
    taskList?.querySelectorAll<HTMLInputElement>("input[type=text]")[i]?.focus();
  };
  const addTask = (at = tasks.length) => {
    tasks.splice(at, 0, { text: "", done: false });
    focusTask(at);
  };
  const removeTask = (i: number) => {
    tasks.splice(i, 1);
    if (!tasks.length) tasks.push({ text: "", done: false });
    focusTask(Math.max(0, i - 1));
  };
  // New rows go back as lines (the server makes them tasks); existing ones as changes.
  const todoText = () =>
    [title.trim() || "To do", ...tasks.filter((t) => !t.id && t.text.trim()).map((t) => `${t.done ? "[x]" : "-"} ${t.text.trim()}`)].join("\n");
  function taskChanges(): TaskChanges {
    const kept = new Map(tasks.filter((t) => t.id).map((t) => [t.id!, t]));
    const update: TaskChanges["update"] = [];
    for (const [id, t] of kept) {
      if (!t.text.trim()) continue;
      const was = before.get(id)!;
      const status = t.done !== (was.status === "done") ? (t.done ? "done" : "todo") : undefined;
      const title = t.text.trim().slice(0, 300);
      if (status || title !== was.title) update.push({ id, title, ...(status ? { status } : {}) });
    }
    return { update, remove: [...before.keys()].filter((id) => !kept.has(id) || !kept.get(id)!.text.trim()) };
  }
  function onTaskKey(e: KeyboardEvent, i: number) {
    if (e.key === "Enter" && !(e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      addTask(i + 1);
    } else if (e.key === "Backspace" && !tasks[i].text && tasks.length > 1) {
      e.preventDefault();
      removeTask(i);
    }
  }

  onMount(() => {
    if (isTodo) return void (title ? focusTask(tasks.length - 1) : document.getElementById("edit-title")?.focus());
    const el = ref;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });

  const save = () => (isTodo ? onSave({ text: todoText() }, taskChanges()) : onSave(item.kind === "note" ? { text, color } : { text }));

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
    if (e.key === "Escape") onCancel();
  }
</script>

<div class="dialog-backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && onCancel()}>
  <div class="dialog {item.kind === 'note' ? `paper-${color}` : 'paper-white'}" role="dialog" aria-label={LABEL[item.kind]}>
    {#if isTodo}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div class="todo-edit" role="group" aria-label="To-do list" {onkeydown}>
        <input id="edit-title" class="todo-edit-title" bind:value={title} placeholder="Title" maxlength={200} />
        <ul class="todo-edit-list" bind:this={taskList}>
          {#each tasks as task, i (task)}
            <li>
              <input type="checkbox" bind:checked={task.done} aria-label="Done" />
              <input
                type="text"
                class:done={task.done}
                bind:value={task.text}
                placeholder="Task"
                maxlength={500}
                onkeydown={(e) => onTaskKey(e, i)}
              />
              <button type="button" class="todo-edit-remove" aria-label="Remove task" onclick={() => removeTask(i)}>×</button>
            </li>
          {/each}
        </ul>
        <button type="button" class="todo-edit-add" onclick={() => addTask()}>+ Add task</button>
      </div>
    {:else}
    <label class="dialog-label" for="edit-text">
      {LABEL[item.kind]}
    </label>
    <textarea
      id="edit-text"
      bind:this={ref}
      bind:value={text}
      {onkeydown}
      rows={item.kind === "photo" || item.kind === "file" ? 2 : 6}
      maxlength={5000}
      placeholder={item.kind === "card" ? "Title\nAnything else" : "Write something"}
    ></textarea>
    {/if}
    {#if item.kind === "note"}
      <div class="swatches" role="radiogroup" aria-label="Paper color">
        {#each NOTE_COLORS as c (c)}
          <button
            type="button"
            role="radio"
            aria-checked={c === color}
            aria-label={c}
            class="swatch paper-{c}{c === color ? ' on' : ''}"
            onclick={() => (color = c)}
          ></button>
        {/each}
      </div>
    {/if}
    {#if !isTodo}<p class="dialog-tip">Wrap words in **double stars** to make them bold.</p>{/if}
    <div class="dialog-buttons">
      <button type="button" onclick={onCancel}>Cancel</button>
      <button type="button" class="primary" onclick={save}>Save</button>
    </div>
  </div>
</div>
