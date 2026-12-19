import { memo } from "react";
import { Item } from "@/lib/types";
import { Rich, splitTitle } from "./text";

function extension(name?: string) {
  const m = name?.match(/\.([A-Za-z0-9]{1,6})$/);
  return m ? m[1].toUpperCase() : "FILE";
}

function ItemView({
  item,
  selected,
  stringFrom,
  fileBase,
}: {
  item: Item;
  selected: boolean;
  stringFrom: boolean;
  fileBase: string;
}) {
  const cls = [
    "item",
    `item-${item.kind}`,
    item.kind === "note" ? `paper-${item.color}` : "",
    selected ? "selected" : "",
    stringFrom ? "string-from" : "",
  ].join(" ");

  let body;
  if (item.kind === "card") {
    const { title, body: rest } = splitTitle(item.text);
    body = (
      <>
        <div className="card-title">{title || "Untitled"}</div>
        {rest && (
          <div className="card-body">
            <Rich text={rest} />
          </div>
        )}
      </>
    );
  } else if (item.kind === "photo") {
    body = (
      <>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`${fileBase}/${item.fileId}`}
          alt={item.text || item.fileName || "Photo"}
          draggable={false}
          style={{ height: item.h - 56 }}
        />
        <div className="caption">{item.text}</div>
      </>
    );
  } else if (item.kind === "file") {
    body = (
      <>
        <div className="file-ext">{extension(item.fileName)}</div>
        <div className="file-label">{item.text || item.fileName}</div>
      </>
    );
  } else {
    body = (
      <div className="note-text">
        {item.text ? <Rich text={item.text} /> : <span className="placeholder">Double-tap to write</span>}
      </div>
    );
  }

  return (
    <div
      className={cls}
      data-item-id={item.id}
      style={{
        left: item.x,
        top: item.y,
        width: item.w,
        height: item.h,
        zIndex: item.z,
        transform: `rotate(${item.rot}deg)`,
      }}
    >
      {body}
      {selected && <span className="resize" data-resize aria-label="Resize" />}
    </div>
  );
}

export default memo(ItemView);
