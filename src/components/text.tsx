import { Fragment, ReactNode } from "react";

/** Renders **bold** spans and line breaks. Nothing else is interpreted. */
export function Rich({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {inline(line)}
          {i < lines.length - 1 && <br />}
        </Fragment>
      ))}
    </>
  );
}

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

function inline(line: string): ReactNode[] {
  return line.split(/(\*\*[^*]+\*\*)/g).flatMap((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return [<strong key={i}>{part.slice(2, -2)}</strong>];
    }
    // Links show as underlined text; the Open link button opens them, so a
    // tap on a note still picks it up instead of leaving the board.
    return part.split(URL_RE).map((bit, j) =>
      /^https?:\/\//.test(bit) ? (
        <span key={`${i}-${j}`} className="link">
          {shortUrl(bit)}
        </span>
      ) : (
        <Fragment key={`${i}-${j}`}>{bit}</Fragment>
      ),
    );
  });
}

/** First line as a plain title, the rest as body. */
export function splitTitle(text: string): { title: string; body: string } {
  const [first = "", ...rest] = text.split("\n");
  return { title: first.replace(/\*\*/g, ""), body: rest.join("\n") };
}
