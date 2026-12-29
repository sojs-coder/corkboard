# Compact table view on phones

The table preview stacked its header, table tabs, project picker and filter bar above the grid, so about half a phone screen was controls and each row was around 80px tall. A long project name also made the project picker wider than the screen, which let the whole page scroll sideways.

## Changes (720px and below only)

- One top bar: menu, table name, Note, Filter.
- Table and project switching moved into the existing sidebar drawer.
- Filters, sort and the original-field buttons sit behind Filter.
- Rows are 36px with a pinned name column. The grid is the only horizontal scroller.
- Selects are capped to the screen width.

`Shell.svelte` gained two optional props (`mobileBar`, `mobileNav`). Pages that don't pass them render as before.

## Evidence

Local PostgreSQL with made-up rows, headless Chrome at 390x664: page scroll width stays 390px on the table, drawer, filter, note, original-row and project views. Desktop at 1280x800 was compared against main. `npm run check` and `npm run build` pass. Not checked on a real iPhone.
