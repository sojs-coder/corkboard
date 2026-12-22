<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { invalidate, invalidateAll } from "$app/navigation";
  import type { SessionRow } from "#lib/accounts/sessions";
  import type { TaskBoardInfo } from "#lib/accounts/taskBoards";
  import { groupOf } from "#lib/codeSessions";
  import { sectionsOf, type Column, type FieldValue, type Task, type TaskStatus } from "#lib/sheets";
  import { FONTS, applyFont, savedFont, type FontKey } from "#lib/fonts";
  import BoardSheet from "./BoardSheet.svelte";
  import ViewTools from "./ViewTools.svelte";
  import { view as sheetView, fieldKey, fieldText, matches, sortRows, type SortKey } from "./rowview.svelte";
  import RelStrings from "./RelStrings.svelte";
  import { itemLabel, linkedIds, pinVal, progress, TYPES, type CellCtx, type ItemRef } from "./cells/meta";
  import {
    type Board as BoardData,
    type Item,
    type ItemKind,
    type Link,
    NOTE_COLORS,
    PIN_COLORS,
  } from "#lib/types";
  import ItemView from "./ItemView.svelte";
  import Strings from "./Strings.svelte";
  import EditDialog from "./EditDialog.svelte";
  import ContactDialog from "./ContactDialog.svelte";
  import FilePreview from "./FilePreview.svelte";
  import { pinPoint } from "./geometry";
  import { api, ApiError, newId, send } from "./api";
  import { firstUrl, toggleTodo } from "./text";
  import { autoLayout } from "./layout";
  import { offCork } from "#lib/pins";
  import { MAX_TEXT } from "#lib/validate";

  interface View {
    x: number;
    y: number;
    s: number;
  }

  type Target = { kind: "item"; id: string } | { kind: "link"; id: string } | { kind: "bg" };
  type Connection = { from: string; at: { x: number; y: number } };

  type Gesture =
    | { t: "none" }
    | { t: "pan"; sx: number; sy: number; v0: View; moved: boolean; target: Target }
    | { t: "drag"; id: string; sx: number; sy: number; ix: number; iy: number; moved: boolean; target: Target; check?: number; task?: string; session?: string }
    | { t: "resize"; id: string; sx: number; sy: number; w0: number; h0: number; moved: boolean }
    | { t: "string"; id: string; sx: number; sy: number }
    | { t: "pinch"; d0: number; mx: number; my: number };

  const MIN_S = 0.12;
  const MAX_S = 3;
  const TAP_SLOP = 6;
  const ITEM_CHOICES = [
    ["note", "Note"], ["card", "Card"], ["contact", "Contact"], ["todo", "To-do"],
    ["link", "Link"], ["photo", "Photo"], ["file", "File"],
  ] as const;
  const clampS = (s: number) => Math.min(MAX_S, Math.max(MIN_S, s));
  const tilt = () => Math.round((Math.random() * 6 - 3) * 10) / 10;

  let {
    initial,
    canSignOut = false,
    accountLink = false,
    fileBase = "/api/files",
    boardId,
    boardName,
    boards = [],
    github = [],
    role,
    columns = [],
    tasks = [],
    people = [],
    itemRefs = [],
    card = null,
    focus = null,
    taskBoard = null,
    sessions = [],
  }: {
    initial: BoardData;
    canSignOut?: boolean;
    accountLink?: boolean;
    /** Where uploads are downloaded from: /api/files, or /api/v2/files in accounts mode. */
    fileBase?: string;
    /** Accounts mode with several boards: which one this is. Unset means the single board. */
    boardId?: string;
    boardName?: string;
    /** The account's boards, for the switcher. */
    boards?: { id: string; name: string }[];
    /** GitHub repos and orgs this board syncs from. */
    github?: string[];
    role?: "owner" | "editor";
    /** The board sheet's custom columns. */
    columns?: Column[];
    /** Tasks on this board (cb_tasks). */
    tasks?: Task[];
    /** People names, for contact cells. */
    people?: string[];
    /** Items on the account's other boards, for "Linked rows". */
    itemRefs?: ItemRef[];
    /** The card whose section to show (see sectionsOf), or null for the whole board. */
    card?: string | null;
    /** An item to select and centre on at start. */
    focus?: string | null;
    /** Set when this board is a task's own board. */
    taskBoard?: TaskBoardInfo | null;
    /** Claude sessions for the Sessions cards: this task's on a task board, else this board's. */
    sessions?: SessionRow[];
  } = $props();

  // A Sessions card's row, opened.
  let openSession = $state<SessionRow | null>(null);
  let starting = $state(false);
  async function startSession() {
    if (!taskBoard) return;
    starting = true;
    try {
      await send("POST", `/api/tasks/${encodeURIComponent(taskBoard.taskId)}/start`);
      await invalidateAll();
      say("Session started.");
    } catch (e) {
      say(e instanceof Error ? e.message : "Couldn't start a session.");
    } finally {
      starting = false;
    }
  }

  type Layout = "sheet" | "split" | "board";
  const LAYOUTS: Layout[] = ["sheet", "split", "board"];
  const NEXT: Record<TaskStatus, TaskStatus> = { todo: "doing", doing: "done", done: "todo" };

  // Every content call names the board when there is one.
  const q = $derived(boardId ? `?board=${encodeURIComponent(boardId)}` : "");
  const viewKey = $derived(boardId ? `cb-view:${boardId}` : "cb-view");

  // Items, links and view are replaced wholesale on every change (never mutated),
  // so $state.raw keeps them cheap and gives children a fresh object per change.
  // svelte-ignore state_referenced_locally
  let items = $state.raw<Record<string, Item>>(Object.fromEntries(initial.items.map((i) => [i.id, i])));
  // svelte-ignore state_referenced_locally
  let links = $state.raw<Link[]>(initial.links);
  // Closed GitHub pins stay in the sheet; on the cork they only show when tied or picked.
  const off = $derived(offCork(Object.values(items), links));
  const onCork = $derived(Object.values(items).filter((i) => !off.has(i.id)));
  let view = $state.raw<View>({ x: 0, y: 0, s: 0.5 });
  let selected = $state<string | null>(null);
  let selectedLink = $state<string | null>(null);
  let stringMode = $state.raw<{ from: string | null } | null>(null);
  let draftString = $state.raw<{ from: string; end: { x: number; y: number }; to?: string } | null>(null);
  let connectionDrop = $state.raw<(Connection & { x: number; y: number }) | null>(null);
  let editing = $state<string | null>(null);
  let newDraft = $state.raw<{ item: Item; connection?: Connection } | null>(null);
  let previewing = $state<{ url: string; name: string } | null>(null);
  let toast = $state<string | null>(null);
  let ready = $state(false);
  // svelte-ignore state_referenced_locally
  let cols = $state.raw<Column[]>(columns);
  // svelte-ignore state_referenced_locally
  let boardTasks = $state.raw<Task[]>(tasks);
  let layout = $state<Layout>("split");
  let font = $state<FontKey>("times");
  // The cork was hidden (sheet only) when it should have been fitted.
  let needsFit = false;

  let app: HTMLDivElement;
  let container: HTMLDivElement;
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: Gesture = { t: "none" };
  let lastTap: { key: string; t: number } | null = null;
  let photoInput: HTMLInputElement;
  let fileInput: HTMLInputElement;
  let importInput: HTMLInputElement;
  let connectionPicker = $state<HTMLElement>();
  let attachTo: Connection | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Svelte state is read live, so these need no ref mirror as in React.
  const updateView = (v: View) => {
    view = v;
  };
  const updateItems = (fn: (cur: Record<string, Item>) => Record<string, Item>) => {
    items = fn(items);
  };

  const say = (msg: string) => {
    toast = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), 3200);
  };

  /** Lays the board out as a graph: most-tied items in the middle. Moves everything, so it asks first. */
  const organize = () => {
    const list = onCork;
    if (list.length < 2) return;
    if (!confirm("Rearrange the whole board, with the most-connected things in the middle?")) return;
    const pos = autoLayout(list, links);
    for (const it of list) {
      const p = pos[it.id];
      if (p && (p.x !== it.x || p.y !== it.y)) patchItem(it.id, { x: p.x, y: p.y });
    }
    fit();
  };

  const save = (p: Promise<unknown>) => p.catch(() => say("Couldn't save that change. Check your connection."));

  // ---------- view ----------

  const fit = () => {
    const el = container;
    const list = onCork;
    if (!el) return;
    if (!el.clientWidth) {
      needsFit = true;
      return;
    }
    needsFit = false;
    const vw = el.clientWidth;
    const vh = el.clientHeight - 90; // leave room for the toolbar
    if (list.length === 0) {
      updateView({ x: vw / 2, y: vh / 2, s: 1 });
      return;
    }
    const minX = Math.min(...list.map((i) => i.x));
    const minY = Math.min(...list.map((i) => i.y));
    const maxX = Math.max(...list.map((i) => i.x + i.w));
    const maxY = Math.max(...list.map((i) => i.y + i.h));
    const pad = 40;
    const s = clampS(Math.min(1, (vw - pad * 2) / (maxX - minX), (vh - pad * 2) / (maxY - minY)));
    updateView({
      x: (vw - (maxX - minX) * s) / 2 - minX * s,
      y: pad + (vh - pad * 2 - (maxY - minY) * s) / 2 - minY * s + 10,
      s,
    });
  };

  /** Brings one item to the middle of the cork. */
  const centerOn = (id: string) => {
    const it = items[id];
    const el = container;
    if (!it || !el?.clientWidth) return;
    const s = Math.max(view.s, 0.5);
    // Already fully on screen at a readable zoom: leave the view alone.
    const left = view.x + it.x * view.s, top = view.y + it.y * view.s;
    if (view.s >= 0.5 && left >= 0 && top >= 0 && left + it.w * view.s <= el.clientWidth && top + it.h * view.s <= el.clientHeight - 90) return;
    updateView({ x: el.clientWidth / 2 - (it.x + it.w / 2) * s, y: (el.clientHeight - 90) / 2 - (it.y + it.h / 2) * s, s });
  };

  const setLayout = async (l: Layout) => {
    layout = l;
    try {
      localStorage.setItem("cb-layout", l);
    } catch {}
    if (l !== "sheet") {
      await tick();
      if (needsFit) fit();
      else if (selected) centerOn(selected);
    }
  };

  const zoomAt = (cx: number, cy: number, factor: number) => {
    const v = view;
    const s = clampS(v.s * factor);
    const wx = (cx - v.x) / v.s;
    const wy = (cy - v.y) / v.s;
    updateView({ x: cx - wx * s, y: cy - wy * s, s });
  };

  onMount(() => {
    font = savedFont();
    if (boardId) {
      const l = localStorage.getItem("cb-layout");
      if (l === "sheet" || l === "split" || l === "board") layout = l;
    }
    const saved = localStorage.getItem(viewKey);
    let restored = false;
    if (saved) {
      try {
        const v = JSON.parse(saved) as View;
        if ([v.x, v.y, v.s].every(Number.isFinite)) {
          updateView({ x: v.x, y: v.y, s: clampS(v.s) });
          restored = true;
        }
      } catch {
        /* ignore */
      }
    }
    if (!restored) fit();
    ready = true;
  });

  // ?item=… selects that item and brings it into view, also on later navigations.
  let lastFocus: string | null = null;
  $effect(() => {
    const f = focus;
    if (!ready || !f || f === lastFocus) return;
    lastFocus = f;
    untrack(() => {
      if (!items[f]) return;
      selected = f;
      selectedLink = null;
      tick().then(() => centerOn(f));
    });
  });

  $effect(() => {
    if (!ready) return;
    const v = view;
    const key = viewKey;
    const t = setTimeout(() => localStorage.setItem(key, JSON.stringify(v)), 300);
    return () => clearTimeout(t);
  });

  // Wheel: pinch on a trackpad (ctrl) or ctrl+wheel zooms, plain scroll pans.
  onMount(() => {
    const el = container;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
      } else {
        const v = view;
        updateView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    // Safari's own page zoom would fight our pinch.
    const stop = (e: Event) => e.preventDefault();
    document.addEventListener("gesturestart", stop);
    document.addEventListener("gesturechange", stop);
    return () => {
      el.removeEventListener("wheel", onWheel);
      document.removeEventListener("gesturestart", stop);
      document.removeEventListener("gesturechange", stop);
    };
  });

  // Pick up changes made on another device when you come back to the tab.
  onMount(() => {
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || gesture.t !== "none") return;
      try {
        const board = (await api("GET", `/api/board${q}`)) as BoardData;
        updateItems(() => Object.fromEntries(board.items.map((i) => [i.id, i])));
        links = board.links;
        if (boardId) {
          const [t, c] = (await Promise.all([
            api("GET", `/api/tasks?board=${encodeURIComponent(boardId)}`),
            api("GET", `/api/columns?scope=${encodeURIComponent(`board:${boardId}`)}`),
          ])) as [{ tasks: Task[] }, { columns: Column[] }];
          boardTasks = t.tasks;
          cols = c.columns;
        }
      } catch (e) {
        // The board was deleted, or you were taken off it.
        if (boardId && e instanceof ApiError && e.status === 404) window.location.href = "/";
        /* otherwise offline: keep what we have */
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  });

  // ---------- item changes ----------

  const maxZ = () => Math.max(0, ...Object.values(items).map((i) => i.z));

  const patchLocal = (id: string, patch: Partial<Item>) =>
    updateItems((cur) => (cur[id] ? { ...cur, [id]: { ...cur[id], ...patch } } : cur));

  // The server turns a to-do's lines into tasks on the card: take its saved text and fetch the tasks.
  const todoSaved = async (p: Promise<unknown>) => {
    const saved = (await p) as Item;
    if (!boardId || saved?.kind !== "todo") return;
    patchLocal(saved.id, { text: saved.text });
    boardTasks = ((await api("GET", `/api/tasks?board=${encodeURIComponent(boardId)}`)) as { tasks: Task[] }).tasks;
  };

  const patchItem = (id: string, patch: Partial<Item>) => {
    patchLocal(id, patch);
    const p = api("PATCH", `/api/items/${id}${q}`, patch);
    save(items[id]?.kind === "todo" && patch.text !== undefined ? todoSaved(p) : p);
  };

  const addItem = (item: Item, edit = false, from?: string) => {
    const show = () => {
      updateItems((cur) => ({ ...cur, [item.id]: item }));
      selected = item.id;
      selectedLink = null;
      if (edit) editing = item.id;
    };
    const posted = api("POST", `/api/items${q}`, item);
    const created = item.kind === "todo" ? todoSaved(posted) : posted;
    if (from) {
      return save(created.then(() => {
        show();
        if (items[from]) addLink(from, item.id);
        else say("Item added. The starting pin was removed.");
      }));
    } else {
      show();
      return save(created);
    }
  };

  /** One custom column value; null clears it. The server merges key by key. */
  const patchField = (id: string, colId: string, v: FieldValue | null) => {
    const it = items[id];
    if (!it) return;
    const f = { ...(it.f ?? {}) };
    if (v == null) delete f[colId];
    else f[colId] = v;
    patchLocal(id, { f });
    save(api("PATCH", `/api/items/${id}${q}`, { f: { [colId]: v } }));
  };

  /** Renames an item: its first line. */
  const setTitle = (id: string, title: string) => {
    const it = items[id];
    if (!it) return;
    const lines = it.text.split("\n");
    lines[0] = title.trim();
    patchItem(id, { text: lines.join("\n") });
  };

  // ---------- tasks on pins ----------

  const setTask = (t: Task) => (boardTasks = boardTasks.map((x) => (x.id === t.id ? t : x)));

  // On a to-do card a tick is done/not done; elsewhere it steps todo → doing → done.
  const cycleTask = async (t: Task, check = false) => {
    const status: TaskStatus = check ? (t.status === "done" ? "todo" : "done") : NEXT[t.status];
    setTask({ ...t, status });
    try {
      setTask((await send("PATCH", `/api/tasks/${encodeURIComponent(t.id)}`, { status })) as Task);
      invalidate("app:nav");
    } catch (e) {
      setTask(t);
      say(e instanceof Error ? e.message : "Couldn't save that task.");
    }
  };

  const addTask = async (itemId: string) => {
    if (!boardId) return;
    const title = prompt("New task")?.trim();
    if (!title) return;
    try {
      const t = (await send("POST", "/api/tasks", { title, boardId, itemId })) as Task;
      boardTasks = [...boardTasks, t];
      invalidate("app:nav");
    } catch (e) {
      say(e instanceof Error ? e.message : "Couldn't add the task.");
    }
  };

  const tasksByItem = $derived.by(() => {
    const m = new Map<string, Task[]>();
    for (const t of boardTasks) if (t.itemId) m.set(t.itemId, [...(m.get(t.itemId) ?? []), t]);
    return m;
  });

  const addOption = (c: Column, opt: string) => {
    const options = [...new Set([...c.options, opt])];
    cols = cols.map((x) => (x.id === c.id ? { ...x, options } : x));
    send("PATCH", `/api/columns/${encodeURIComponent(c.id)}`, { options }).catch(() => {});
  };

  /** A sheet row is a new card on the cork. */
  const addRow = async () => {
    // Inside a card's section, a new row is a note tied to that card; otherwise a new card.
    const head = section ? items[section.card] : null;
    const item = head
      ? newItem("note", { w: 220, h: 160, color: "yellow", pin: "red", rot: tilt(), text: "New note" },
          { x: head.x + head.w + 160 + (Math.random() - 0.5) * 80, y: head.y + head.h / 2 + (Math.random() - 0.5) * 160 })
      : newItem("card", { w: 250, h: 130, color: "white", pin: "red", rot: tilt() / 2, text: "New card" });
    if (head) {
      // Tied once the server has it, so the string's foreign key holds.
      await addItem(item, false, head.id);
      invalidate("app:nav");
    } else addItem(item);
    await tick();
    const el = document.querySelector<HTMLInputElement>(`[data-row-title="${item.id}"]`);
    el?.focus();
    el?.select();
  };

  const selectRow = (id: string) => {
    selected = id;
    selectedLink = null;
    centerOn(id);
  };

  // ---------- chains, progress, pin tags ----------

  // The section the card governs; a card with nothing tied yet is still its own (one-row) section.
  const section = $derived.by(() => {
    if (card == null || !items[card]) return null;
    const s = sectionsOf(Object.values(items), links).find((x) => x.card === card);
    const [first, ...rest] = items[card].text.split("\n");
    return s ?? { card, name: first.trim() || "Untitled card", description: rest.join("\n").trim(), ids: [card] };
  });
  const chainIds = $derived(section ? new Set(section.ids) : null);
  // With no section open, selecting something highlights the section(s) it belongs to.
  const selSections = $derived.by(() => {
    if (section || !selected || !items[selected]) return null;
    const ids = new Set<string>();
    for (const s of sectionsOf(Object.values(items), links)) if (s.ids.includes(selected)) s.ids.forEach((id) => ids.add(id));
    return ids.size ? ids : null;
  });
  // Selecting a pin brings its sheet row into view (split and sheet layouts).
  $effect(() => {
    const id = selected;
    if (id && layout !== "board") document.querySelector(`tr[data-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  });
  const chainName = $derived(section?.name ?? "");
  // Search and chips narrow the sheet and dim the pins that don't match.
  const CHIPS = [
    { id: "card", label: "Cards" },
    { id: "contact", label: "Contacts" },
    { id: "tasks", label: "Has tasks" },
    { id: "open", label: "Open tasks" },
  ];
  let showFilter = $state(false);
  const filtering = $derived(showFilter || sheetView.chips.size > 0 || !!sheetView.q);
  const tasksOf = (id: string) => boardTasks.filter((t) => t.itemId === id);
  const viewMatch = $derived.by(() => {
    const chips = sheetView.chips;
    const q = sheetView.q;
    if (!chips.size && !q.trim()) return null;
    const kinds = ["card", "contact"].filter((k) => chips.has(k));
    const ids = new Set<string>();
    for (const it of Object.values(items)) {
      const ts = tasksOf(it.id);
      if (kinds.length && !kinds.includes(it.kind)) continue;
      if (chips.has("tasks") && !ts.length) continue;
      if (chips.has("open") && !ts.some((t) => t.status !== "done")) continue;
      const c = it.contact;
      const text = [it.text, it.fileName, c?.role, c?.company, c?.email, ...Object.values(it.f ?? {}).map(fieldText), ...ts.map((t) => t.title)];
      if (matches(q, text.filter(Boolean).join(" "))) ids.add(it.id);
    }
    return ids;
  });
  const STATUS_RANK = { todo: 0, doing: 1, done: 2 } as const;
  const rowKey = (it: Item, k: string): SortKey => {
    if (k === "kind") return it.kind;
    if (k === "item") return itemLabel(it).toLowerCase();
    if (k === "tasks") {
      const ts = tasksOf(it.id);
      return ts.length ? Math.min(...ts.map((t) => STATUS_RANK[t.status])) * 1000 - ts.length : null;
    }
    const c = cols.find((x) => x.id === k);
    return c ? fieldKey(c, it.f?.[c.id]) : null;
  };
  // In a section, its card comes first unless the sheet is sorted.
  const rows = $derived.by(() => {
    const base = Object.values(items).filter((i) => (!chainIds || chainIds.has(i.id)) && (!viewMatch || viewMatch.has(i.id)));
    const s = sheetView.sort;
    return s ? sortRows(base, (it) => rowKey(it, s.key), s.dir) : base.sort((a, b) => (a.id === card ? -1 : b.id === card ? 1 : 0));
  });
  const relCols = $derived(cols.filter((c) => c.type === "relation"));

  const rollupFor = (id: string) => {
    const linked = linkedIds(id, items[id]?.f, relCols, Object.values(items));
    return progress(boardTasks.filter((t) => t.itemId && linked.has(t.itemId)));
  };

  const tagsFor = (it: Item) =>
    cols.flatMap((c) => {
      const v = pinVal(c, it.f?.[c.id], c.type === "rollup" ? rollupFor(it.id) : null);
      return v ? [{ text: `${TYPES[c.type].icon} ${c.name} · ${v}` }] : [];
    });

  const ctx = $derived<CellCtx>({
    people,
    boards,
    items: [
      ...Object.values(items).map((i) => ({ id: i.id, boardId: boardId ?? "", kind: i.kind, label: itemLabel(i) })),
      ...itemRefs.filter((r) => r.boardId !== boardId),
    ],
    rollup: rollupFor,
    uploadBoard: boardId,
  });

  const deleteItem = (id: string) => {
    updateItems((cur) => {
      const next = { ...cur };
      delete next[id];
      return next;
    });
    links = links.filter((l) => l.from !== id && l.to !== id);
    selected = null;
    save(api("DELETE", `/api/items/${id}${q}`));
  };

  const addLink = (from: string, to: string) => {
    const exists = links.some((l) => (l.from === from && l.to === to) || (l.from === to && l.to === from));
    if (exists) {
      say("Those two are already tied together.");
      return;
    }
    const link: Link = { id: newId(), from, to, color: "red" };
    links = [...links, link];
    api("POST", `/api/links${q}`, link).catch(() => {
      links = links.filter((l) => l.id !== link.id);
      say("Couldn't save that string. Check your connection.");
    });
  };

  const deleteLink = (id: string) => {
    links = links.filter((l) => l.id !== id);
    selectedLink = null;
    save(api("DELETE", `/api/links/${id}${q}`));
  };

  /** Middle of what's on screen, in board coordinates. */
  const screenCenter = () => {
    const el = container;
    const v = view;
    return {
      x: (el.clientWidth / 2 - v.x) / v.s,
      y: (el.clientHeight / 2 - 40 - v.y) / v.s,
    };
  };

  const newItem = (kind: ItemKind, extra: Partial<Item>, at?: { x: number; y: number }): Item => {
    const w = extra.w ?? 190;
    const h = extra.h ?? 180;
    // A little scatter so new things don't land exactly on top of each other.
    const c =
      at ??
      (() => {
        const m = screenCenter();
        return { x: m.x + (Math.random() - 0.5) * 120, y: m.y + (Math.random() - 0.5) * 80 };
      })();
    return {
      id: newId(),
      kind,
      x: Math.round(c.x - w / 2),
      y: Math.round(c.y - h / 2),
      w,
      h,
      rot: tilt(),
      z: maxZ() + 1,
      color: "yellow",
      pin: PIN_COLORS[Math.floor(Math.random() * 4)],
      text: "",
      updatedAt: new Date().toISOString(),
      ...extra,
    };
  };

  function atConnection(item: Item, connection?: Connection) {
    if (!connection) return item;
    const pin = pinPoint(item);
    return { ...item, x: Math.round(item.x + connection.at.x - pin.x), y: Math.round(item.y + connection.at.y - pin.y) };
  }

  const addTextItem = (kind: Exclude<ItemKind, "photo" | "file">, connection?: Connection) => {
    const defaults = {
      note: {},
      card: { w: 250, h: 130, color: "white", pin: "red", rot: tilt() / 2 },
      contact: { w: 290, h: 114, color: "white", pin: "blue", rot: tilt() / 2 },
      todo: { w: 250, h: 200, color: "white", text: "To do\n", rot: tilt() / 2 },
      link: { w: 240, h: 110, color: "white", rot: tilt() / 2 },
      sessions: { w: 280, h: 220, color: "white", pin: "yellow", text: "Sessions", rot: tilt() / 2 },
    } satisfies Record<Exclude<ItemKind, "photo" | "file">, Partial<Item>>;
    const item = atConnection(newItem(kind, defaults[kind], connection?.at), connection);
    if (connection || kind === "contact") {
      newDraft = { item, connection };
      editing = item.id;
    } else {
      addItem(item, kind !== "sessions");
    }
  };

  const copyEmail = async (email: string) => {
    try {
      await navigator.clipboard.writeText(email);
      say("Email copied.");
    } catch {
      say("Clipboard unavailable. Open the contact to select the email.");
    }
  };

  const upload = async (file: File, at?: { x: number; y: number }, connection?: Connection) => {
    say(`Pinning ${file.name}…`);
    const fd = new FormData();
    fd.append("file", file);
    let meta: { id: string; name: string; mime: string };
    try {
      const res = await fetch(`/api/files${q}`, { method: "POST", body: fd });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      meta = await res.json();
    } catch {
      say(`Couldn't upload ${file.name}.`);
      return;
    }
    let size: { w: number; h: number } | null = null;
    if (file.type.startsWith("image/")) {
      size = await new Promise((resolve) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          resolve({ w: img.naturalWidth, h: img.naturalHeight });
          URL.revokeObjectURL(url);
        };
        img.onerror = () => {
          resolve(null);
          URL.revokeObjectURL(url);
        };
        img.src = url;
      });
    }
    const common = { fileId: meta.id, fileName: meta.name, mime: meta.mime, color: "white" as const };
    let item: Item;
    if (size) {
      const imgW = 220;
      const imgH = Math.round(Math.min(330, Math.max(120, (imgW * size.h) / size.w)));
      item = newItem("photo", { ...common, w: 240, h: 10 + imgH + 46, text: "" }, at);
    } else {
      item = newItem("file", { ...common, w: 210, h: 150, text: meta.name.replace(/\.[^.]+$/, "") }, at);
    }
    addItem(atConnection(item, connection), false, connection?.from);
    say(`Pinned ${file.name}.`);
  };

  const pickFiles = (input: HTMLInputElement, connection?: Connection) => {
    attachTo = connection;
    input.click();
  };

  const onFiles = (list: FileList | null) => {
    const connection = attachTo;
    attachTo = undefined;
    if (!list) return;
    const c = connection?.at ?? screenCenter();
    Array.from(list).forEach((f, i) => {
      const at = { x: c.x + i * 30, y: c.y + i * 30 };
      return upload(f, at, connection ? { from: connection.from, at } : undefined);
    });
  };

  const closeConnectionPicker = () => {
    connectionPicker?.hidePopover();
    connectionDrop = null;
  };

  const dismissConnectionPicker = (e: PointerEvent) => {
    if (connectionDrop && !connectionPicker?.contains(e.target as Node)) closeConnectionPicker();
  };

  const openConnectionPicker = async (e: PointerEvent, from: string) => {
    const p = local(e);
    const at = { x: (p.x - view.x) / view.s, y: (p.y - view.y) / view.s };
    const drop = { from, at, x: e.clientX, y: e.clientY };
    connectionDrop = drop;
    await tick();
    const picker = connectionPicker;
    if (connectionDrop !== drop || !picker) return;
    picker.showPopover();
    const { width, height } = picker.getBoundingClientRect();
    picker.style.left = `${Math.max(8, Math.min(drop.x, innerWidth - width - 8))}px`;
    picker.style.top = `${Math.max(8, Math.min(drop.y, innerHeight - height - 8))}px`;
    picker.querySelector("button")?.focus();
  };

  const chooseConnectedItem = (kind: ItemKind, connection: Connection) => {
    closeConnectionPicker();
    if (kind === "photo" || kind === "file") {
      pickFiles(kind === "photo" ? photoInput : fileInput, connection);
    } else {
      addTextItem(kind, connection);
    }
  };

  // ---------- pointer gestures ----------

  const local = (e: { clientX: number; clientY: number }) => {
    const r = container.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const targetOf = (el: EventTarget | null): Target => {
    const node = el as Element | null;
    const pin = node?.closest?.<HTMLElement>("[data-pin-id]");
    if (pin?.dataset.pinId) return { kind: "item", id: pin.dataset.pinId };
    const link = node?.closest?.("[data-link-id]") as HTMLElement | SVGElement | null;
    if (link) return { kind: "link", id: link.getAttribute("data-link-id")! };
    const item = node?.closest?.("[data-item-id]") as HTMLElement | null;
    if (item) return { kind: "item", id: item.dataset.itemId! };
    return { kind: "bg" };
  };

  const pointerTarget = (e: PointerEvent) => {
    // Pointer capture keeps events on the viewport, even over another item.
    const node = document.elementFromPoint(e.clientX, e.clientY);
    return container.contains(node) ? targetOf(node) : null;
  };

  const startPinch = () => {
    const [a, b] = Array.from(pointers.values());
    gesture = {
      t: "pinch",
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
    };
  };

  const finishDrag = (g: Gesture) => {
    if (g.t === "drag" && g.moved) {
      const it = items[g.id];
      if (it) save(api("PATCH", `/api/items/${g.id}${q}`, { x: it.x, y: it.y, z: it.z }));
    }
    if (g.t === "resize" && g.moved) {
      const it = items[g.id];
      if (it) save(api("PATCH", `/api/items/${g.id}${q}`, { w: it.w, h: it.h }));
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (editing || previewing) return;
    const node = e.target as Element;
    if (!stringMode && node.closest("[data-contact-copy]")) return;
    container?.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 1) {
      const target = targetOf(e.target);
      if (target.kind === "item" && !stringMode && node.closest("[data-pin-id]")) {
        gesture = { t: "string", id: target.id, sx: p.x, sy: p.y };
      } else if (target.kind === "item" && node.closest("[data-resize]")) {
        const it = items[target.id];
        gesture = { t: "resize", id: target.id, sx: p.x, sy: p.y, w0: it.w, h0: it.h, moved: false };
      } else if (target.kind === "item" && !stringMode) {
        const it = items[target.id];
        // A tap on a to-do checkbox ticks it; a drag from it still moves the card.
        const box = node.closest<HTMLElement>("[data-todo-line]")?.dataset.todoLine;
        const task = node.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;
        const session = node.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId;
        gesture = { t: "drag", id: target.id, sx: p.x, sy: p.y, ix: it.x, iy: it.y, moved: false, target, check: box ? Number(box) : undefined, task, session };
      } else {
        gesture = { t: "pan", sx: p.x, sy: p.y, v0: view, moved: false, target };
      }
    } else if (pointers.size === 2) {
      finishDrag(gesture);
      draftString = null;
      startPinch();
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    const p = local(e);
    pointers.set(e.pointerId, p);
    const g = gesture;
    if (g.t === "string") {
      if (!draftString && Math.hypot(p.x - g.sx, p.y - g.sy) < TAP_SLOP) return;
      const target = pointerTarget(e);
      const to = target?.kind === "item" && target.id !== g.id ? items[target.id] : undefined;
      const end = to ? pinPoint(to) : { x: (p.x - view.x) / view.s, y: (p.y - view.y) / view.s };
      draftString = { from: g.id, to: to?.id, end };
      return;
    }
    if (g.t === "pinch" && pointers.size >= 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      zoomAt(mx, my, d / g.d0);
      const v = view;
      updateView({ ...v, x: v.x + mx - g.mx, y: v.y + my - g.my });
      g.d0 = d;
      g.mx = mx;
      g.my = my;
      return;
    }
    if (g.t === "pan" || g.t === "drag" || g.t === "resize") {
      const dx = p.x - g.sx;
      const dy = p.y - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < TAP_SLOP) return;
      if (g.t === "pan") {
        g.moved = true;
        updateView({ ...g.v0, x: g.v0.x + dx, y: g.v0.y + dy });
      } else if (g.t === "drag") {
        const s = view.s;
        if (!g.moved) {
          g.moved = true;
          selected = g.id;
          selectedLink = null;
          patchLocal(g.id, { z: maxZ() + 1 });
        }
        patchLocal(g.id, { x: Math.round(g.ix + dx / s), y: Math.round(g.iy + dy / s) });
      } else {
        g.moved = true;
        const s = view.s;
        const it = items[g.id];
        const w = Math.max(110, Math.round(g.w0 + dx / s));
        let h = Math.max(90, Math.round(g.h0 + dy / s));
        if (it?.kind === "photo") h = Math.round((g.h0 - 56) * (w / g.w0) + 56);
        patchLocal(g.id, { w, h });
      }
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    const g = gesture;
    if (g.t === "pinch") {
      if (pointers.size === 1) {
        const [rest] = Array.from(pointers.values());
        gesture = { t: "pan", sx: rest.x, sy: rest.y, v0: view, moved: true, target: { kind: "bg" } };
      } else if (pointers.size === 0) {
        gesture = { t: "none" };
      }
      return;
    }
    if (pointers.size > 0) return;
    gesture = { t: "none" };
    if (g.t === "string") {
      const p = local(e);
      const dragged = draftString || Math.hypot(p.x - g.sx, p.y - g.sy) >= TAP_SLOP;
      draftString = null;
      if (e.type !== "pointerup") return;
      if (dragged) {
        const target = pointerTarget(e);
        if (target?.kind === "item" && target.id !== g.id) addLink(g.id, target.id);
        else if (target?.kind === "bg") void openConnectionPicker(e, g.id);
      } else {
        onTap({ kind: "item", id: g.id });
      }
      return;
    }
    if (g.t === "drag" || g.t === "resize") finishDrag(g);
    if (g.t === "drag" && !g.moved && g.check !== undefined && e.type === "pointerup") {
      const it = items[g.id];
      if (it) patchItem(g.id, { text: toggleTodo(it.text, g.check) });
      return;
    }
    if (g.t === "drag" && !g.moved && g.task && e.type === "pointerup") {
      const t = boardTasks.find((x) => x.id === g.task);
      if (t) cycleTask(t, items[g.id]?.kind === "todo");
      return;
    }
    if (g.t === "drag" && !g.moved && g.session && e.type === "pointerup") {
      openSession = sessions.find((s) => s.id === g.session) ?? null;
      return;
    }
    if ((g.t === "drag" || g.t === "pan") && !g.moved && e.type === "pointerup") onTap(g.target);
  };

  const onTap = (target: Target) => {
    const key = target.kind === "bg" ? "bg" : `${target.kind}:${target.id}`;
    const now = Date.now();
    const double = lastTap?.key === key && now - lastTap.t < 350;
    lastTap = { key, t: now };

    if (stringMode) {
      if (target.kind !== "item") return;
      if (!stringMode.from) {
        stringMode = { from: target.id };
        selected = target.id;
      } else if (stringMode.from !== target.id) {
        addLink(stringMode.from, target.id);
        stringMode = null;
        selected = target.id;
      }
      return;
    }
    if (target.kind === "item") {
      selected = target.id;
      selectedLink = null;
      if (double && items[target.id]?.kind !== "sessions") editing = target.id;
    } else if (target.kind === "link") {
      selectedLink = target.id;
      selected = null;
    } else {
      selected = null;
      selectedLink = null;
    }
  };

  // ---------- keyboard ----------

  const onKey = (e: KeyboardEvent) => {
    if (editing || previewing || e.defaultPrevented || e.isComposing) return;
    if (connectionDrop) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeConnectionPicker();
      }
      return;
    }
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.isContentEditable || target?.closest("input, textarea, select, [role='textbox']")) return;

    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^[a-z0]$/i.test(e.key)) {
      const key = e.key.toUpperCase();
      const button = app.querySelector<HTMLButtonElement>(`button[aria-keyshortcuts="${key}"]:not([hidden], [hidden] *)`);
      if (button) {
        e.preventDefault();
        if (!e.repeat && gesture.t === "none") button.click();
        return;
      }
    }

    const tag = target?.tagName;
    if (e.key !== "Escape" && (tag === "BUTTON" || tag === "A")) return;
    if (e.key === "Escape") {
      if (gesture.t === "string") gesture = { t: "none" };
      draftString = null;
      stringMode = null;
      selected = null;
      selectedLink = null;
    } else if (boardId && layout === "sheet") {
      // Nothing on the cork to act on.
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (selected) deleteItem(selected);
      else if (selectedLink) deleteLink(selectedLink);
    } else if (e.key === "Enter" && selected) {
      e.preventDefault();
      editing = selected;
    }
  };

  // ---------- drop files from the desktop ----------

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const v = view;
    const p = local(e);
    const at = { x: (p.x - v.x) / v.s, y: (p.y - v.y) / v.s };
    Array.from(e.dataTransfer?.files ?? []).forEach((f, i) => upload(f, { x: at.x + i * 30, y: at.y + i * 30 }));
  };

  // ---------- paste from the clipboard ----------

  /** A lone web address becomes a link; any other text a note. */
  const pasteText = (raw: string) => {
    const text = raw.trim().slice(0, MAX_TEXT);
    if (!text) return false;
    if (/^https?:\/\/\S+$/.test(text)) addItem(newItem("link", { w: 240, h: 110, color: "white", rot: tilt() / 2, text }));
    else addItem(newItem("note", { text }));
    return true;
  };

  const pasteFiles = (files: File[]) => {
    const c = screenCenter();
    files.forEach((f, i) => upload(f, { x: c.x + i * 30, y: c.y + i * 30 }));
  };

  /** Ctrl+V / ⌘V anywhere on the board (not while typing in a field). Files win over text. */
  const onPaste = (e: ClipboardEvent) => {
    if (editing || previewing || connectionDrop) return;
    const t = e.target instanceof HTMLElement ? e.target : null;
    if (t?.isContentEditable || t?.closest("input, textarea, select, [role='textbox']")) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!files.length && !text.trim()) return;
    e.preventDefault();
    if (files.length) pasteFiles(files);
    else pasteText(text);
  };

  /** The Paste button: reads the clipboard directly (the browser may ask permission first). */
  const pasteButton = async () => {
    try {
      const files: File[] = [];
      let text = "";
      if (navigator.clipboard.read) {
        for (const entry of await navigator.clipboard.read()) {
          const type = entry.types.find((t) => !t.startsWith("text/"));
          if (type) {
            const blob = await entry.getType(type);
            files.push(new File([blob], `pasted.${type.split("/")[1] || "bin"}`, { type }));
          } else if (entry.types.includes("text/plain")) {
            text += await (await entry.getType("text/plain")).text();
          }
        }
      } else {
        text = await navigator.clipboard.readText();
      }
      if (files.length) pasteFiles(files);
      else if (!pasteText(text)) say("Nothing to paste.");
    } catch {
      say("Couldn't read the clipboard here. Try Ctrl+V (⌘V on a Mac).");
    }
  };

  // ---------- render ----------

  const corkItems = $derived(selected && off.has(selected) && items[selected] ? [...onCork, items[selected]] : onCork);
  const sorted = $derived([...corkItems].sort((a, b) => a.z - b.z));
  const sel = $derived(selected ? (items[selected] ?? null) : null);
  const editItem = $derived(editing ? (newDraft?.item ?? items[editing]) : null);
  const visibleDraft = $derived(draftString ?? (connectionDrop ? { from: connectionDrop.from, end: connectionDrop.at } : null));

  function cancelEdit() {
    newDraft = null;
    editing = null;
  }

  function saveEdit(patch: Partial<Item>, changes?: { update: { id: string; title: string; status?: TaskStatus }[]; remove: string[] }) {
    if (!editItem) return;
    // A to-do's existing tasks: renamed, ticked or removed in the editor.
    if (changes && (changes.update.length || changes.remove.length)) {
      save(Promise.all([
        ...changes.update.map(async ({ id, ...c }) => setTask((await send("PATCH", `/api/tasks/${encodeURIComponent(id)}`, c)) as Task)),
        ...changes.remove.map(async (id) => {
          await send("DELETE", `/api/tasks/${encodeURIComponent(id)}`);
          boardTasks = boardTasks.filter((t) => t.id !== id);
        }),
      ]));
    }
    if (newDraft) addItem({ ...editItem, ...patch }, false, newDraft.connection?.from);
    else patchItem(editItem.id, patch);
    cancelEdit();
  }
  // Whole pixels, so the cork tiles meet without hairline seams.
  const corkSize = $derived(Math.max(8, Math.round(520 * view.s)));
  const bx = $derived(Math.round(view.x));
  const by = $derived(Math.round(view.y));

  const importBoard = async (file: File | undefined) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const res = (await api("POST", `/api/import${q}`, data)) as { added: { items: number; links: number } };
      const board = (await api("GET", `/api/board${q}`)) as BoardData;
      updateItems(() => Object.fromEntries(board.items.map((i) => [i.id, i])));
      links = board.links;
      say(`Added ${res.added.items} things and ${res.added.links} strings.`);
      setTimeout(fit, 50);
    } catch {
      say("That file couldn't be imported.");
    }
  };

  let syncing = $state(false);
  const syncGithub = async () => {
    if (!boardId || syncing) return;
    syncing = true;
    try {
      const r = (await send("POST", `/api/boards/${encodeURIComponent(boardId)}/github`)) as {
        added: number;
        updated: number;
        closed: number;
        warnings: string[];
      };
      const board = (await api("GET", `/api/board${q}`)) as BoardData;
      updateItems(() => Object.fromEntries(board.items.map((i) => [i.id, i])));
      links = board.links;
      say(
        `GitHub: ${r.added} new, ${r.updated} updated, ${r.closed} closed.` +
          (r.warnings.length ? ` Couldn't read ${r.warnings.join(", ")}.` : ""),
      );
    } catch (e) {
      say(e instanceof Error ? e.message : "GitHub sync failed.");
    } finally {
      syncing = false;
    }
  };

  const exportBoard = () => {
    const blob = new Blob([JSON.stringify({ items: Object.values(items), links }, null, 1)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `corkboard-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const signOut = async () => {
    await fetch("/api/logout", { method: "POST" }).catch(() => null);
    window.location.href = "/login";
  };
</script>

<svelte:window onkeydown={onKey} onpaste={onPaste} onpointerdown={dismissConnectionPicker} />

{#snippet cork()}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    bind:this={container}
    class="viewport{stringMode || draftString ? ' stringing' : ''}"
    style:background-size="{corkSize}px {corkSize}px, {corkSize * 3}px {corkSize * 3}px"
    style:background-position="{bx}px {by}px, {bx}px {by}px"
    style:visibility={ready ? "visible" : "hidden"}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onlostpointercapture={onPointerUp}
    ondragover={(e) => e.preventDefault()}
    ondrop={onDrop}
  >
    <div class="world" style:transform="translate3d({view.x}px, {view.y}px, 0) scale({view.s})" style:--pin-hit="{Math.min(56, 24 / view.s)}px">
      <div class="layer-items">
        {#each sorted as it (it.id)}
          <ItemView
            item={it}
            selected={it.id === selected}
            stringFrom={(visibleDraft?.from ?? stringMode?.from) === it.id}
            scale={view.s}
            {fileBase}
            dim={(!!chainIds && !chainIds.has(it.id)) || (!!selSections && !selSections.has(it.id)) || (!!viewMatch && !viewMatch.has(it.id))}
            tasks={tasksByItem.get(it.id)}
            sessions={it.kind === "sessions" ? sessions : []}
            tags={boardId ? tagsFor(it) : []}
            onOpenContact={() => (editing = it.id)}
            onCopyEmail={copyEmail}
          />
        {/each}
      </div>
      <Strings {items} {links} {selectedLink} draft={visibleDraft} />
      {#if boardId}<RelStrings items={Object.fromEntries(corkItems.map((i) => [i.id, i]))} columns={cols} />{/if}
      <div class="layer-pins">
        {#each sorted as it (it.id)}
          {@const p = pinPoint(it)}
          <button
            type="button"
            class="pin pin-{it.pin}"
            class:pin-target={draftString?.to === it.id}
            data-pin-id={it.id}
            aria-label="String from pin: {it.text.split('\n', 1)[0].slice(0, 80) || it.fileName || 'Untitled'}"
            aria-pressed={stringMode?.from === it.id}
            style:left="{p.x}px"
            style:top="{p.y}px"
            onclick={(e) => {
              if (e.detail !== 0) return;
              stringMode ??= { from: null };
              onTap({ kind: "item", id: it.id });
            }}
          ></button>
        {/each}
      </div>
    </div>
  </div>
  <div class="frame" aria-hidden="true"></div>

  {#if !boardId}
    <div class="topbar" hidden={!!stringMode}>
      <button class="chip" onclick={fit} aria-keyshortcuts="0" title="Show everything (0)">Fit</button>
      <button class="chip" onclick={organize} aria-keyshortcuts="O" title="Arrange as a graph, most-connected in the middle (O)">Organize</button>
      <button class="chip" onclick={() => importInput?.click()} aria-keyshortcuts="I" title="Add notes from a board file (I)">Import</button>
      <button class="chip" onclick={exportBoard} aria-keyshortcuts="E" title="Download the board as a file (E)">Export</button>
      {#if accountLink}
        <a class="chip" href="/account" title="MCP credentials">Account</a>
      {/if}
      {#if canSignOut}
        <button class="chip" onclick={signOut}>Sign out</button>
      {/if}
    </div>
  {/if}

  {#if stringMode}
    <div class="hint">
      <span>{stringMode.from ? "Now tap where the string goes" : "Tap the first thing to tie"}</span>
      <button onclick={() => (stringMode = null)}>Cancel</button>
    </div>
  {/if}

  {#if (sel || selectedLink) && !stringMode}
    <div class="actions">
      {#if sel}
        {@const url = sel.fileId ? null : firstUrl(sel.text)}
        <button onclick={() => (editing = sel.id)}>Edit</button>
        {#if boardId}<button onclick={() => addTask(sel.id)}>+ Task</button>{/if}
        {#if sel.kind === "note"}
          <button
            onclick={() =>
              patchItem(sel.id, {
                color: NOTE_COLORS[(NOTE_COLORS.indexOf(sel.color) + 1) % NOTE_COLORS.length],
              })}
          >
            Color
          </button>
        {/if}
        <button
          onclick={() =>
            patchItem(sel.id, { pin: PIN_COLORS[(PIN_COLORS.indexOf(sel.pin) + 1) % PIN_COLORS.length] })}
        >
          Pin
        </button>
        <button onclick={() => (stringMode = { from: sel.id })}>String</button>
        {#if url}
          <a class="button" href={url} target="_blank" rel="noreferrer noopener">Open link</a>
        {/if}
        {#if sel.fileId}
          {@const fileUrl = `${fileBase}/${sel.fileId}`}
          <button onclick={() => (previewing = { url: fileUrl, name: sel.fileName || sel.text || "Attachment" })}>Preview</button>
          <a class="button" href="{fileUrl}?download" download>Download</a>
        {/if}
        <button class="danger" onclick={() => deleteItem(sel.id)}>Remove</button>
      {/if}
      {#if selectedLink}
        {@const linkId = selectedLink}
        <button class="danger" onclick={() => deleteLink(linkId)}>Cut string</button>
      {/if}
    </div>
  {/if}

  {#if connectionDrop}
    {@const drop = connectionDrop}
    <div
      bind:this={connectionPicker}
      class="connection-picker"
      popover="manual"
      role="group"
      aria-label="Add connected item"
    >
      {#each ITEM_CHOICES as [kind, label] (kind)}
        <button type="button" onclick={() => chooseConnectedItem(kind, drop)}>
          <i class="ico ico-{kind}" aria-hidden="true"></i>
          {label}
        </button>
      {/each}
    </div>
  {/if}

  <nav class="toolbar" aria-label="Add to the board">
    <button onclick={() => addTextItem("note")} aria-keyshortcuts="N" title="New note (N)">
      <i class="ico ico-note"></i>
      Note
    </button>
    <button onclick={() => addTextItem("card")} aria-keyshortcuts="C" title="New card (C)">
      <i class="ico ico-card"></i>
      Card
    </button>
    <button onclick={() => addTextItem("contact")} aria-keyshortcuts="K" title="New contact (K)">
      <i class="ico ico-contact"></i>
      Contact
    </button>
    <button onclick={pasteButton} title="Paste from the clipboard (or press Ctrl+V)">
      <i class="ico ico-paste"></i>
      Paste
    </button>
    <button onclick={() => addTextItem("todo")} aria-keyshortcuts="T" title="New to-do list (T)">
      <i class="ico ico-todo"></i>
      To-do
    </button>
    <button onclick={() => addTextItem("link")} aria-keyshortcuts="L" title="New link (L)">
      <i class="ico ico-link"></i>
      Link
    </button>
    <button onclick={() => pickFiles(photoInput)} aria-keyshortcuts="P" title="Add photo (P)">
      <i class="ico ico-photo"></i>
      Photo
    </button>
    <button onclick={() => pickFiles(fileInput)} aria-keyshortcuts="F" title="Add file (F)">
      <i class="ico ico-file"></i>
      File
    </button>
    {#if boardId}
      <button onclick={() => addTextItem("sessions")} title="Sessions card: this board's Claude sessions">
        <i class="ico ico-sessions"></i>
        Sessions
      </button>
    {/if}
    <button class={stringMode ? "on" : ""} onclick={() => (stringMode = stringMode ? null : { from: selected })} aria-keyshortcuts="S" title="String tool (S)">
      <i class="ico ico-string"></i>
      String
    </button>
  </nav>
{/snippet}

<div bind:this={app} class={boardId ? "bwrap" : "app"}>
  {#if boardId}
    <header class="pagehead bhead">
      <h1>
        {#if chainIds}<a href="/b/{encodeURIComponent(boardId)}">{boardName}</a> <span class="crumb">› ⌁ {chainName}</span>
        {:else if taskBoard}<a href={taskBoard.parentId ? `/b/${encodeURIComponent(taskBoard.parentId)}` : "/tasks"}>{taskBoard.parentName ?? "Tasks"}</a> <span class="crumb">›</span> {boardName}
        {:else}{boardName}{/if}
      </h1>
      <div class="seg" role="group" aria-label="View">
        {#each LAYOUTS as l (l)}
          <button class:on={layout === l} class:split={l === "split"} aria-pressed={layout === l} onclick={() => setLayout(l)}>{l[0].toUpperCase() + l.slice(1)}</button>
        {/each}
      </div>
      <button class="btn ftog" class:on={filtering} aria-expanded={filtering} title="Search and filter" onclick={() => (showFilter = !showFilter)}>⌕</button>
      <div class="vwrap" class:open={filtering}><ViewTools chips={CHIPS} label="Search board" /></div>
      <div class="tools">
        {#if taskBoard?.startable}
          <button class="btn" onclick={startSession} disabled={starting} title="Start a Claude Code session on this task's issue">{starting ? "Starting…" : "▶ Start session"}</button>
        {/if}
        <button class="btn" onclick={fit} aria-keyshortcuts="0" title="Show everything (0)">Fit</button>
        <button class="btn" onclick={organize} aria-keyshortcuts="O" title="Arrange as a graph, most-connected in the middle (O)">Organize</button>
        <select class="btn" bind:value={font} onchange={() => applyFont(font, true)} title="Board font" aria-label="Board font">
          {#each Object.entries(FONTS) as [key, f] (key)}<option value={key}>{f.label}</option>{/each}
        </select>
        {#if github.length}
          <button class="btn" onclick={syncGithub} disabled={syncing} title="Pull open issues and PRs from {github.join(', ')}">{syncing ? "Syncing…" : "Sync GitHub"}</button>
        {/if}
        <a class="btn" href="/b/{encodeURIComponent(boardId)}/share" title={role === "owner" ? "Share codes and members" : "Members"}>Share</a>
        <details class="more">
          <summary class="btn" title="More">⋯</summary>
          <div class="menu">
            <button class="mob" onclick={fit}>Fit</button>
            <button class="mob" onclick={organize}>Organize</button>
            {#if github.length}<button class="mob" onclick={syncGithub} disabled={syncing}>{syncing ? "Syncing…" : "Sync GitHub"}</button>{/if}
            <a class="mob" href="/b/{encodeURIComponent(boardId)}/share">Share</a>
            <button onclick={() => importInput?.click()} aria-keyshortcuts="I" title="Add notes from a board file (I)">Import</button>
            <button onclick={exportBoard} aria-keyshortcuts="E" title="Download the board as a file (E)">Export</button>
          </div>
        </details>
      </div>
    </header>
    {#if section?.description}<p class="secdesc">{section.description}</p>{/if}
    <div class="work l-{layout}">
      {#if layout !== "board"}
        <div class="sheetpane">
          <BoardSheet
            {rows}
            {items}
            {links}
            columns={cols}
            tasks={boardTasks}
            {ctx}
            scope={`board:${boardId}`}
            {selected}
            onselect={selectRow}
            onopen={(id) => (editing = id)}
            ontitle={setTitle}
            onfield={patchField}
            oncolumns={(c) => (cols = c)}
            onaddoption={addOption}
            onaddrow={addRow}
            onaddtask={addTask}
            oncycle={cycleTask}
          />
        </div>
      {/if}
      <div class="app embedded" hidden={layout === "sheet"}>
        {@render cork()}
      </div>
    </div>
  {:else}
    {@render cork()}
  {/if}

  {#if toast}
    <div class="toast">{toast}</div>
  {/if}

  {#if previewing}
    <FilePreview {...previewing} onClose={() => (previewing = null)} />
  {/if}

  <input
    bind:this={photoInput}
    type="file"
    accept="image/*"
    multiple
    hidden
    oncancel={() => (attachTo = undefined)}
    onchange={(e) => {
      onFiles(e.currentTarget.files);
      e.currentTarget.value = "";
    }}
  />
  <input
    bind:this={importInput}
    type="file"
    accept="application/json,.json"
    hidden
    onchange={(e) => {
      importBoard(e.currentTarget.files?.[0]);
      e.currentTarget.value = "";
    }}
  />
  <input
    bind:this={fileInput}
    type="file"
    multiple
    hidden
    oncancel={() => (attachTo = undefined)}
    onchange={(e) => {
      onFiles(e.currentTarget.files);
      e.currentTarget.value = "";
    }}
  />

  {#if editItem?.kind === "contact"}
    <ContactDialog
      item={editItem}
      {boardId}
      onCancel={cancelEdit}
      onSave={(text, contact) => saveEdit({ text, contact })}
    />
  {:else if openSession}
    {@const s = openSession}
    {@const g = s.task?.github}
    <div class="dialog-backdrop" role="presentation" onpointerdown={(e) => e.target === e.currentTarget && (openSession = null)}>
      <div class="dialog sdlg" role="dialog" aria-label="Session">
        <span class="dialog-label">Session · {({ running: "Running", review: "Needs review", done: "Done" })[groupOf(g)]}</span>
        <h2>{s.task?.title ?? "Session"}</h2>
        <div class="smeta">{s.repo ?? ""}{s.issue ? ` · issue #${s.issue}` : ""} · started {new Date(s.createdAt).toLocaleString()}</div>
        <div class="srow">
          {#if g?.pr}<a class="sh-chip" href={g.url ?? `https://github.com/${s.repo}/pull/${g.pr}`} target="_blank" rel="noopener noreferrer">PR #{g.pr}</a>{/if}
          {#if g?.draft}<span class="sh-tag">draft</span>{/if}
          {#if g?.state}<span class="sh-tag">{g.state}</span>{/if}
          {#if g?.ci}<span class="sh-tag">CI {g.ci}</span>{/if}
          {#if g?.review}<span class="sh-tag">{g.review}</span>{/if}
          {#if !g?.pr}<span class="sh-tag">no PR yet</span>{/if}
        </div>
        <span class="dialog-label">Sent</span>
        <p class="ssent">This board's routine prompt, then the task's title and description.</p>
        <div class="dialog-buttons">
          <button onclick={() => (openSession = null)}>Close</button>
          <a class="primary sopen" href={s.url} target="_blank" rel="noopener noreferrer">Open in Claude Code ↗</a>
        </div>
      </div>
    </div>
  {:else if editItem}
    <EditDialog item={editItem} cardTasks={editItem.kind === "todo" ? boardTasks.filter((t) => t.itemId === editItem.id) : []} onCancel={cancelEdit} onSave={saveEdit} />
  {/if}
</div>

<style>
  .bwrap { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--panel); color: var(--ink); }
  .bhead { gap: 12px; }
  .sdlg { width: min(560px, 100%); }
  .sdlg h2 { margin: 0 0 4px; font: 600 18px var(--ui); }
  .smeta { font: 11px var(--mono); color: #888; margin-bottom: 14px; }
  .srow { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 18px; }
  .ssent { margin: 0; font-size: 14px; line-height: 1.5; }
  .sopen { padding: 10px 16px; font: 600 14px var(--ui); background: #1c1c1a; color: #fff; text-decoration: none; }
  .bhead h1 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .bhead h1 a { color: inherit; text-decoration: none; }
  .crumb { color: #888; font-weight: 400; }
  .secdesc { margin: 0; padding: 8px 20px; border-bottom: 1px solid var(--rule); font-size: 13px; color: #555; white-space: pre-wrap; max-height: 5.5em; overflow: auto; flex: none; }
  .seg { margin-left: auto; display: flex; border: 1px solid var(--ink); border-radius: 6px; overflow: hidden; flex: none; }
  .seg button { padding: 4px 11px; font: 12px var(--mono); background: none; border: 0; color: inherit; }
  .seg button.on { background: var(--ink); color: #fff; }
  .tools { display: flex; gap: 6px; align-items: center; flex: none; }
  .tools .btn { padding: 3px 9px; border-color: var(--rule); }
  .tools .btn:hover { border-color: var(--ink); }
  .tools select.btn { max-width: 120px; }
  .more { position: relative; }
  .more summary { list-style: none; }
  .more summary::-webkit-details-marker { display: none; }
  .menu { position: absolute; right: 0; top: calc(100% + 4px); z-index: 30; display: grid; min-width: 120px; background: #fff; border: 1px solid var(--ink); border-radius: 6px; box-shadow: 0 10px 40px #0002; padding: 4px; }
  .vwrap { display: contents; }
  .ftog, .menu .mob { display: none; }
  .menu a { display: block; padding: 6px 8px; font: 13px var(--ui); color: inherit; text-decoration: none; border-radius: 4px; }
  .menu button { text-align: left; background: none; border: 0; padding: 6px 8px; font: 13px var(--ui); color: inherit; border-radius: 4px; }
  .menu button:hover { background: #f0f0ec; }
  .work { flex: 1; min-height: 0; display: grid; }
  .work.l-split { grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); }
  .work.l-sheet, .work.l-board { grid-template-columns: minmax(0, 1fr); }
  .sheetpane { overflow: auto; min-width: 0; }
  .l-split .sheetpane { border-right: 1px solid var(--rule); }
  .app.embedded { position: relative; overflow: hidden; min-width: 0; }

  /* Phones: header wraps, Split stacks the sheet above the board. */
  @media (max-width: 720px) {
    /* Phones: one header row (name, Sheet/Board, search, ⋯); search and chips fold out below. */
    .bhead { flex-wrap: wrap; gap: 8px; padding: 10px 12px; }
    .bhead h1 { flex: 1 1 0; font-size: 17px; }
    .seg { margin-left: 0; }
    .seg button { min-height: 40px; padding: 0 10px; }
    .seg button.split { display: none; }
    .seg button.split.on + button { background: var(--ink); color: #fff; }
    .ftog { display: inline-flex; align-items: center; justify-content: center; min-width: 40px; }
    .ftog.on { background: var(--ink); color: #fff; }
    .vwrap { display: none; }
    .vwrap.open { display: block; flex: 1 1 100%; order: 5; }
    .vwrap :global(.vt) { margin-left: 0; }
    .tools { flex: none; }
    .tools > .btn { display: none; }
    .menu .mob { display: block; }
    .menu a { min-height: 40px; display: flex; align-items: center; }
    /* Split doesn't fit a phone: show the board alone. */
    .work.l-split .sheetpane { display: none; }
    .secdesc { padding: 8px 12px; }
    .work.l-split { grid-template-columns: minmax(0, 1fr); }
    .menu button { min-height: 40px; }
  }
</style>
