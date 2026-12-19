"use client";

import { useEffect, useRef, useState } from "react";
import { Item, NOTE_COLORS, NoteColor } from "@/lib/types";

const LABEL: Record<Item["kind"], string> = {
  note: "Note",
  card: "Card (first line is the title)",
  photo: "Caption",
  file: "Label",
};

export default function EditDialog({
  item,
  onSave,
  onCancel,
}: {
  item: Item;
  onSave: (patch: Partial<Item>) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(item.text);
  const [color, setColor] = useState<NoteColor>(item.color);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = () => onSave(item.kind === "note" ? { text, color } : { text });

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className={`dialog ${item.kind === "note" ? `paper-${color}` : "paper-white"}`} role="dialog" aria-label={LABEL[item.kind]}>
        <label className="dialog-label" htmlFor="edit-text">
          {LABEL[item.kind]}
        </label>
        <textarea
          id="edit-text"
          ref={ref}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
            if (e.key === "Escape") onCancel();
          }}
          rows={item.kind === "photo" || item.kind === "file" ? 2 : 6}
          maxLength={5000}
          placeholder={item.kind === "card" ? "Title\nAnything else" : "Write something"}
        />
        {item.kind === "note" && (
          <div className="swatches" role="radiogroup" aria-label="Paper color">
            {NOTE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={c === color}
                aria-label={c}
                className={`swatch paper-${c}${c === color ? " on" : ""}`}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        )}
        <p className="dialog-tip">Wrap words in **double stars** to make them bold.</p>
        <div className="dialog-buttons">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
