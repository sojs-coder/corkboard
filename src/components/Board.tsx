"use client";

import NextLink from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Board as BoardData,
  Item,
  ItemKind,
  Link,
  NOTE_COLORS,
  PIN_COLORS,
} from "@/lib/types";
import ItemView from "./ItemView";
import Strings, { pinPoint } from "./Strings";
import EditDialog from "./EditDialog";
import { api, newId } from "./api";
import { firstUrl } from "./text";

interface View {
  x: number;
  y: number;
  s: number;
}

type Target = { kind: "item"; id: string } | { kind: "link"; id: string } | { kind: "bg" };

type Gesture =
  | { t: "none" }
  | { t: "pan"; sx: number; sy: number; v0: View; moved: boolean; target: Target }
  | { t: "drag"; id: string; sx: number; sy: number; ix: number; iy: number; moved: boolean; target: Target }
  | { t: "resize"; id: string; sx: number; sy: number; w0: number; h0: number; moved: boolean }
  | { t: "pinch"; d0: number; mx0: number; my0: number; v0: View };

const MIN_S = 0.12;
const MAX_S = 3;
const TAP_SLOP = 6;
const clampS = (s: number) => Math.min(MAX_S, Math.max(MIN_S, s));
const tilt = () => Math.round((Math.random() * 6 - 3) * 10) / 10;

export default function Board({
  initial,
  canSignOut,
  accountLink = false,
  fileBase = "/api/files",
}: {
  initial: BoardData;
  canSignOut: boolean;
  accountLink?: boolean;
  /** Where uploads are downloaded from: /api/files, or /api/v2/files in accounts mode. */
  fileBase?: string;
}) {
  const [items, setItems] = useState<Record<string, Item>>(() =>
    Object.fromEntries(initial.items.map((i) => [i.id, i])),
  );
  const [links, setLinks] = useState<Link[]>(initial.links);
  const [view, setView] = useState<View>({ x: 0, y: 0, s: 0.5 });
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedLink, setSelectedLink] = useState<string | null>(null);
  const [stringMode, setStringMode] = useState<{ from: string | null } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<View>(view);
  const itemsRef = useRef(items);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture>({ t: "none" });
  const lastTap = useRef<{ key: string; t: number } | null>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The refs always hold the latest view and items, so pointer handlers
  // never read a value from a render that hasn't happened yet.
  const updateView = useCallback((v: View) => {
    viewRef.current = v;
    setView(v);
  }, []);
  const updateItems = useCallback((fn: (cur: Record<string, Item>) => Record<string, Item>) => {
    itemsRef.current = fn(itemsRef.current);
    setItems(itemsRef.current);
  }, []);

  const say = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const save = useCallback(
    (p: Promise<unknown>) => p.catch(() => say("Couldn't save that change. Check your connection.")),
    [say],
  );

  // ---------- view ----------

  const fit = useCallback(() => {
    const el = containerRef.current;
    const list = Object.values(itemsRef.current);
    if (!el) return;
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
  }, [updateView]);

  useEffect(() => {
    const saved = localStorage.getItem("cb-view");
    let restored = false;
    if (saved) {
      try {
        const v = JSON.parse(saved) as View;
        if ([v.x, v.y, v.s].every(Number.isFinite)) {
          // Restoring the last view needs localStorage, which only exists after mount.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          updateView({ x: v.x, y: v.y, s: clampS(v.s) });
          restored = true;
        }
      } catch {
        /* ignore */
      }
    }
    if (!restored) fit();
    setReady(true);
  }, [fit, updateView]);

  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => localStorage.setItem("cb-view", JSON.stringify(view)), 300);
    return () => clearTimeout(t);
  }, [view, ready]);

  const zoomAt = useCallback((cx: number, cy: number, factor: number) => {
    const v = viewRef.current;
    const s = clampS(v.s * factor);
    const wx = (cx - v.x) / v.s;
    const wy = (cy - v.y) / v.s;
    updateView({ x: cx - wx * s, y: cy - wy * s, s });
  }, [updateView]);

  // Wheel: pinch on a trackpad (ctrl) or ctrl+wheel zooms, plain scroll pans.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.01));
      } else {
        const v = viewRef.current;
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
  }, [zoomAt, updateView]);

  // Pick up changes made on another device when you come back to the tab.
  useEffect(() => {
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || gesture.current.t !== "none") return;
      try {
        const board = (await api("GET", "/api/board")) as BoardData;
        updateItems(() => Object.fromEntries(board.items.map((i) => [i.id, i])));
        setLinks(board.links);
      } catch {
        /* offline: keep what we have */
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [updateItems]);

  // ---------- item changes ----------

  const maxZ = () => Math.max(0, ...Object.values(itemsRef.current).map((i) => i.z));

  const patchLocal = useCallback(
    (id: string, patch: Partial<Item>) =>
      updateItems((cur) => (cur[id] ? { ...cur, [id]: { ...cur[id], ...patch } } : cur)),
    [updateItems],
  );

  const patchItem = useCallback(
    (id: string, patch: Partial<Item>) => {
      patchLocal(id, patch);
      save(api("PATCH", `/api/items/${id}`, patch));
    },
    [save, patchLocal],
  );

  const addItem = useCallback(
    (item: Item, edit = false) => {
      updateItems((cur) => ({ ...cur, [item.id]: item }));
      setSelected(item.id);
      setSelectedLink(null);
      save(api("POST", "/api/items", item));
      if (edit) setEditing(item.id);
    },
    [save, updateItems],
  );

  const deleteItem = useCallback(
    (id: string) => {
      updateItems((cur) => {
        const next = { ...cur };
        delete next[id];
        return next;
      });
      setLinks((cur) => cur.filter((l) => l.from !== id && l.to !== id));
      setSelected(null);
      save(api("DELETE", `/api/items/${id}`));
    },
    [save, updateItems],
  );

  const addLink = useCallback(
    (from: string, to: string) => {
      const exists = links.some(
        (l) => (l.from === from && l.to === to) || (l.from === to && l.to === from),
      );
      if (exists) {
        say("Those two are already tied together.");
        return;
      }
      const link: Link = { id: newId(), from, to, color: "red" };
      setLinks((cur) => [...cur, link]);
      save(api("POST", "/api/links", link));
    },
    [links, save, say],
  );

  const deleteLink = useCallback(
    (id: string) => {
      setLinks((cur) => cur.filter((l) => l.id !== id));
      setSelectedLink(null);
      save(api("DELETE", `/api/links/${id}`));
    },
    [save],
  );

  /** Middle of what's on screen, in board coordinates. */
  const screenCenter = () => {
    const el = containerRef.current!;
    const v = viewRef.current;
    return {
      x: (el.clientWidth / 2 - v.x) / v.s,
      y: (el.clientHeight / 2 - 40 - v.y) / v.s,
    };
  };

  const newItem = (kind: ItemKind, extra: Partial<Item>, at?: { x: number; y: number }): Item => {
    const w = extra.w ?? 190;
    const h = extra.h ?? 180;
    // A little scatter so new things don't land exactly on top of each other.
    const c = at ?? (() => {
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

  const addNote = () => addItem(newItem("note", {}), true);
  const addCard = () =>
    addItem(newItem("card", { w: 250, h: 130, color: "white", pin: "red", rot: tilt() / 2 }), true);

  const upload = useCallback(
    async (file: File, at?: { x: number; y: number }) => {
      say(`Pinning ${file.name}…`);
      const fd = new FormData();
      fd.append("file", file);
      let meta: { id: string; name: string; mime: string };
      try {
        const res = await fetch("/api/files", { method: "POST", body: fd });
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
      if (size) {
        const imgW = 220;
        const imgH = Math.round(Math.min(330, Math.max(120, (imgW * size.h) / size.w)));
        addItem(newItem("photo", { ...common, w: 240, h: 10 + imgH + 46, text: "" }, at));
      } else {
        addItem(newItem("file", { ...common, w: 210, h: 150, text: meta.name.replace(/\.[^.]+$/, "") }, at));
      }
      say(`Pinned ${file.name}.`);
    },
    // newItem reads refs only
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [addItem, say],
  );

  const onFiles = (list: FileList | null) => {
    if (!list) return;
    const c = screenCenter();
    Array.from(list).forEach((f, i) => upload(f, { x: c.x + i * 30, y: c.y + i * 30 }));
  };

  // ---------- pointer gestures ----------

  const local = (e: { clientX: number; clientY: number }) => {
    const r = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const targetOf = (el: EventTarget | null): Target => {
    const node = el as Element | null;
    const link = node?.closest?.("[data-link-id]") as HTMLElement | SVGElement | null;
    if (link) return { kind: "link", id: link.getAttribute("data-link-id")! };
    const item = node?.closest?.("[data-item-id]") as HTMLElement | null;
    if (item) return { kind: "item", id: item.dataset.itemId! };
    return { kind: "bg" };
  };

  const startPinch = () => {
    const [a, b] = Array.from(pointers.current.values());
    gesture.current = {
      t: "pinch",
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      mx0: (a.x + b.x) / 2,
      my0: (a.y + b.y) / 2,
      v0: viewRef.current,
    };
  };

  const finishDrag = (g: Gesture) => {
    if (g.t === "drag" && g.moved) {
      const it = itemsRef.current[g.id];
      if (it) save(api("PATCH", `/api/items/${g.id}`, { x: it.x, y: it.y, z: it.z }));
    }
    if (g.t === "resize" && g.moved) {
      const it = itemsRef.current[g.id];
      if (it) save(api("PATCH", `/api/items/${g.id}`, { w: it.w, h: it.h }));
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (editing) return;
    containerRef.current?.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 1) {
      const target = targetOf(e.target);
      const resizeEl = (e.target as Element).closest?.("[data-resize]") as HTMLElement | null;
      if (resizeEl && target.kind === "item") {
        const it = itemsRef.current[target.id];
        gesture.current = { t: "resize", id: target.id, sx: p.x, sy: p.y, w0: it.w, h0: it.h, moved: false };
      } else if (target.kind === "item" && !stringMode) {
        const it = itemsRef.current[target.id];
        gesture.current = { t: "drag", id: target.id, sx: p.x, sy: p.y, ix: it.x, iy: it.y, moved: false, target };
      } else {
        gesture.current = { t: "pan", sx: p.x, sy: p.y, v0: viewRef.current, moved: false, target };
      }
    } else if (pointers.current.size === 2) {
      finishDrag(gesture.current);
      startPinch();
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    const g = gesture.current;
    if (g.t === "pinch" && pointers.current.size >= 2) {
      const [a, b] = Array.from(pointers.current.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const s = clampS((g.v0.s * d) / g.d0);
      const wx = (g.mx0 - g.v0.x) / g.v0.s;
      const wy = (g.my0 - g.v0.y) / g.v0.s;
      updateView({ x: mx - wx * s, y: my - wy * s, s });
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
        const s = viewRef.current.s;
        if (!g.moved) {
          g.moved = true;
          setSelected(g.id);
          setSelectedLink(null);
          patchLocal(g.id, { z: maxZ() + 1 });
        }
        patchLocal(g.id, { x: Math.round(g.ix + dx / s), y: Math.round(g.iy + dy / s) });
      } else {
        g.moved = true;
        const s = viewRef.current.s;
        const it = itemsRef.current[g.id];
        const w = Math.max(110, Math.round(g.w0 + dx / s));
        let h = Math.max(90, Math.round(g.h0 + dy / s));
        if (it?.kind === "photo") h = Math.round((g.h0 - 56) * (w / g.w0) + 56);
        patchLocal(g.id, { w, h });
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (g.t === "pinch") {
      if (pointers.current.size === 1) {
        const [rest] = Array.from(pointers.current.values());
        gesture.current = { t: "pan", sx: rest.x, sy: rest.y, v0: viewRef.current, moved: true, target: { kind: "bg" } };
      } else if (pointers.current.size === 0) {
        gesture.current = { t: "none" };
      }
      return;
    }
    if (pointers.current.size > 0) return;
    gesture.current = { t: "none" };
    if (g.t === "drag" || g.t === "resize") finishDrag(g);
    if ((g.t === "drag" || g.t === "pan") && !g.moved && e.type === "pointerup") onTap(g.target);
  };

  const onTap = (target: Target) => {
    const key = target.kind === "bg" ? "bg" : `${target.kind}:${target.id}`;
    const now = Date.now();
    const double = lastTap.current?.key === key && now - lastTap.current.t < 350;
    lastTap.current = { key, t: now };

    if (stringMode) {
      if (target.kind !== "item") return;
      if (!stringMode.from) {
        setStringMode({ from: target.id });
        setSelected(target.id);
      } else if (stringMode.from !== target.id) {
        addLink(stringMode.from, target.id);
        setStringMode(null);
        setSelected(target.id);
      }
      return;
    }
    if (target.kind === "item") {
      setSelected(target.id);
      setSelectedLink(null);
      if (double) setEditing(target.id);
    } else if (target.kind === "link") {
      setSelectedLink(target.id);
      setSelected(null);
    } else {
      setSelected(null);
      setSelectedLink(null);
    }
  };

  // ---------- keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        setStringMode(null);
        setSelected(null);
        setSelectedLink(null);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selected) deleteItem(selected);
        else if (selectedLink) deleteLink(selectedLink);
      } else if (e.key === "Enter" && selected) {
        e.preventDefault();
        setEditing(selected);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, selected, selectedLink, deleteItem, deleteLink]);

  // ---------- drop files from the desktop ----------

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const v = viewRef.current;
    const p = local(e);
    const at = { x: (p.x - v.x) / v.s, y: (p.y - v.y) / v.s };
    Array.from(e.dataTransfer.files).forEach((f, i) =>
      upload(f, { x: at.x + i * 30, y: at.y + i * 30 }),
    );
  };

  // ---------- render ----------

  const sorted = useMemo(() => Object.values(items).sort((a, b) => a.z - b.z), [items]);
  const sel = selected ? items[selected] : null;
  // Whole pixels, so the cork tiles meet without hairline seams.
  const corkSize = Math.max(8, Math.round(520 * view.s));
  const bx = Math.round(view.x);
  const by = Math.round(view.y);

  const importBoard = async (file: File | undefined) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const res = (await api("POST", "/api/import", data)) as { added: { items: number; links: number } };
      const board = (await api("GET", "/api/board")) as BoardData;
      updateItems(() => Object.fromEntries(board.items.map((i) => [i.id, i])));
      setLinks(board.links);
      say(`Added ${res.added.items} things and ${res.added.links} strings.`);
      setTimeout(fit, 50);
    } catch {
      say("That file couldn't be imported.");
    }
  };

  const exportBoard = () => {
    const blob = new Blob([JSON.stringify({ items: Object.values(itemsRef.current), links }, null, 1)], {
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

  return (
    <div className="app">
      <div
        ref={containerRef}
        className={`viewport${stringMode ? " stringing" : ""}`}
        style={{
          backgroundSize: `${corkSize}px ${corkSize}px, ${corkSize * 3}px ${corkSize * 3}px`,
          backgroundPosition: `${bx}px ${by}px, ${bx}px ${by}px`,
          visibility: ready ? "visible" : "hidden",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
      >
        <div
          className="world"
          style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.s})` }}
        >
          <div className="layer-items">
            {sorted.map((it) => (
              <ItemView
                key={it.id}
                item={it}
                selected={it.id === selected}
                stringFrom={stringMode?.from === it.id}
                fileBase={fileBase}
              />
            ))}
          </div>
          <Strings items={items} links={links} selectedLink={selectedLink} />
          <div className="layer-pins">
            {sorted.map((it) => {
              const p = pinPoint(it);
              return <span key={it.id} className={`pin pin-${it.pin}`} style={{ left: p.x, top: p.y }} />;
            })}
          </div>
        </div>
      </div>
      <div className="frame" aria-hidden />

      <div className="topbar" hidden={!!stringMode}>
        <button className="chip" onClick={fit} title="Show everything">
          Fit
        </button>
        <button className="chip" onClick={() => importInput.current?.click()} title="Add notes from a board file">
          Import
        </button>
        <button className="chip" onClick={exportBoard} title="Download the board as a file">
          Export
        </button>
        {accountLink && (
          <NextLink className="chip" href="/account" title="MCP credentials and invites">
            Account
          </NextLink>
        )}
        {canSignOut && (
          <button className="chip" onClick={signOut}>
            Sign out
          </button>
        )}
      </div>

      {stringMode && (
        <div className="hint">
          <span>{stringMode.from ? "Now tap where the string goes" : "Tap the first thing to tie"}</span>
          <button onClick={() => setStringMode(null)}>Cancel</button>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}

      {(sel || selectedLink) && !stringMode && (
        <div className="actions">
          {sel && (
            <>
              <button onClick={() => setEditing(sel.id)}>Edit</button>
              {sel.kind === "note" && (
                <button
                  onClick={() =>
                    patchItem(sel.id, {
                      color: NOTE_COLORS[(NOTE_COLORS.indexOf(sel.color) + 1) % NOTE_COLORS.length],
                    })
                  }
                >
                  Color
                </button>
              )}
              <button
                onClick={() =>
                  patchItem(sel.id, { pin: PIN_COLORS[(PIN_COLORS.indexOf(sel.pin) + 1) % PIN_COLORS.length] })
                }
              >
                Pin
              </button>
              <button onClick={() => setStringMode({ from: sel.id })}>String</button>
              {!sel.fileId && firstUrl(sel.text) && (
                <a className="button" href={firstUrl(sel.text)!} target="_blank" rel="noreferrer noopener">
                  Open link
                </a>
              )}
              {sel.fileId && (
                <a className="button" href={`${fileBase}/${sel.fileId}`} target="_blank" rel="noreferrer">
                  Open
                </a>
              )}
              <button className="danger" onClick={() => deleteItem(sel.id)}>
                Remove
              </button>
            </>
          )}
          {selectedLink && (
            <button className="danger" onClick={() => deleteLink(selectedLink)}>
              Cut string
            </button>
          )}
        </div>
      )}

      <nav className="toolbar" aria-label="Add to the board">
        <button onClick={addNote}>
          <i className="ico ico-note" />
          Note
        </button>
        <button onClick={addCard}>
          <i className="ico ico-card" />
          Card
        </button>
        <button onClick={() => photoInput.current?.click()}>
          <i className="ico ico-photo" />
          Photo
        </button>
        <button onClick={() => fileInput.current?.click()}>
          <i className="ico ico-file" />
          File
        </button>
        <button
          className={stringMode ? "on" : ""}
          onClick={() => setStringMode(stringMode ? null : { from: selected })}
        >
          <i className="ico ico-string" />
          String
        </button>
      </nav>

      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={importInput}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          importBoard(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {editing && items[editing] && (
        <EditDialog
          item={items[editing]}
          onCancel={() => setEditing(null)}
          onSave={(patch) => {
            patchItem(editing, patch);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
