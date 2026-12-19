/** Board fonts: each sets the note/body font (--hand) and the title font (--type). */
export const FONTS = {
  times: { label: "Times New Roman", hand: '"Times New Roman", Times, serif', type: '"Times New Roman", Times, serif' },
  handwritten: {
    label: "Handwritten",
    hand: '"Caveat", "Bradley Hand", "Segoe Print", cursive',
    type: '"Special Elite", "Courier New", monospace',
  },
  sans: { label: "Sans serif", hand: "system-ui, sans-serif", type: "system-ui, sans-serif" },
  mono: { label: "Typewriter", hand: '"Courier New", monospace', type: '"Special Elite", "Courier New", monospace' },
} as const;

export type FontKey = keyof typeof FONTS;
const KEY = "cb-font";

// ponytail: saved per browser, not per account; move to the account row if it should follow you across devices.
export function savedFont(): FontKey {
  try {
    const v = localStorage.getItem(KEY);
    if (v && v in FONTS) return v as FontKey;
  } catch {}
  return "times";
}

export function applyFont(key: FontKey, save = false) {
  const f = FONTS[key];
  document.documentElement.style.setProperty("--hand", f.hand);
  document.documentElement.style.setProperty("--type", f.type);
  if (save) {
    try {
      localStorage.setItem(KEY, key);
    } catch {}
  }
}
