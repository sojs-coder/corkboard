import { page } from "$app/state";
import { goto } from "$app/navigation";
import { fieldKey, fieldText, matches, sortRows, type SortKey } from "#lib/rowsort";
export { fieldKey, fieldText, matches, sortRows, type SortKey };

// Sort, search and filter chips for a sheet, kept in the URL (?q=, ?s=col or -col, ?f=chip,chip)
// so a view can be bookmarked or linked to.

// Shallow updates land in page.shallow.url, not page.url; real navigations clear it.
const url = () => page.shallow?.url ?? page.url;

function setParam(name: string, value: string) {
  const u = new URL(url().href);
  if (value) u.searchParams.set(name, value);
  else u.searchParams.delete(name);
  goto(u, { shallow: true, replace: true, state: page.state });
}

/** The URL-backed view state of the current page. */
export const view = {
  get q() { return url().searchParams.get("q") ?? ""; },
  set q(v: string) { setParam("q", v); },
  get sort(): { key: string; dir: 1 | -1 } | null {
    const s = url().searchParams.get("s");
    return s ? (s.startsWith("-") ? { key: s.slice(1), dir: -1 } : { key: s, dir: 1 }) : null;
  },
  /** Click on a header: ascending, then descending, then off. */
  cycle(key: string) {
    const s = view.sort;
    setParam("s", s?.key !== key ? key : s.dir === 1 ? "-" + key : "");
  },
  get chips(): Set<string> { return new Set((url().searchParams.get("f") ?? "").split(",").filter(Boolean)); },
  toggle(chip: string) {
    const c = view.chips;
    if (c.has(chip)) c.delete(chip);
    else c.add(chip);
    setParam("f", [...c].join(","));
  },
};
