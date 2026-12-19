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
