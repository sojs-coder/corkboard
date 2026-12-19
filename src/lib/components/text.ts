/** A run of board text: plain, **bold**, or a web address shown shortened. */
export type Token =
  | { kind: "text"; text: string }
  | { kind: "bold"; text: string }
  | { kind: "link"; text: string };

const URL_RE = /(https?:\/\/[^\s)]+)/g;

/** The first web address in a text, for the Open link button. */
export function firstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s)]+/);
  return m ? m[0] : null;
}

const DONE = /^\s*\[[xX]\]\s*/;
const OPEN = /^\s*(\[ ?\]|[-*])\s*/;

/**
 * A to-do card: the first line is its title, every other non-blank line a
 * task. "[x] " in front marks a task done; "[ ] ", "- " or nothing means open.
 * `line` is the task's line number in the text, for toggling.
 */
export function todoParts(text: string): { title: string; tasks: { line: number; text: string; done: boolean }[] } {
  const lines = text.split("\n");
  const tasks = lines.slice(1).flatMap((raw, i) => {
    if (!raw.trim()) return [];
    const done = DONE.test(raw);
    return [{ line: i + 1, text: raw.replace(done ? DONE : OPEN, "").trim(), done }];
  });
  return { title: lines[0]?.trim() ?? "", tasks };
}

/** The text with one task line's done mark flipped. Other lines are kept exactly. */
export function toggleTodo(text: string, line: number): string {
  const lines = text.split("\n");
  const raw = lines[line];
  if (line < 1 || raw === undefined || !raw.trim()) return text;
  if (DONE.test(raw)) {
    // Unticked text that starts like a mark ("- ", "[ ]") keeps an explicit "[ ] " so its wording survives.
    const rest = raw.replace(DONE, "");
    lines[line] = OPEN.test(rest) || DONE.test(rest) ? `[ ] ${rest}` : rest;
  } else {
    lines[line] = `[x] ${raw.replace(OPEN, "")}`;
  }
  return lines.join("\n");
}

/** A link item's parts: its first web address, the rest of the text as its title, and the bare host. */
export function linkParts(text: string): { url: string | null; title: string; host: string } {
  const url = firstUrl(text);
  const title = (url ? text.replace(url, "") : text).replace(/\s+/g, " ").trim();
  let host = "";
  try {
    if (url) host = new URL(url).host.replace(/^www\./, "");
  } catch {}
  return { url, title, host };
}

/** A web address shortened for a small note: host and the start of the path. */
function shortUrl(url: string) {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname;
    return u.host.replace(/^www\./, "") + (path.length > 14 ? path.slice(0, 13) + "…" : path);
  } catch {
    return url;
  }
}

function inline(line: string): Token[] {
  return line.split(/(\*\*[^*]+\*\*)/g).flatMap((part): Token[] => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return [{ kind: "bold", text: part.slice(2, -2) }];
    }
    // Links show as underlined text; the Open link button opens them, so a
    // tap on a note still picks it up instead of leaving the board.
    return part
      .split(URL_RE)
      .filter((bit) => bit !== "")
      .map((bit): Token =>
        /^https?:\/\//.test(bit) ? { kind: "link", text: shortUrl(bit) } : { kind: "text", text: bit },
      );
  });
}

/** Splits text into lines of tokens. Only **bold** and links are interpreted. */
export function tokenize(text: string): Token[][] {
  return text.split("\n").map(inline);
}

/** First line as a plain title, the rest as body. */
export function splitTitle(text: string): { title: string; body: string } {
  const [first = "", ...rest] = text.split("\n");
  return { title: first.replace(/\*\*/g, ""), body: rest.join("\n") };
}
