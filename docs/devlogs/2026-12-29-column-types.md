# Column types

Every table column has a type: text, number, currency, date, select, multi-select tags, list, markdown, checkbox or link. The type picks the editor, the sort order and the filter choices.

- The registry is `src/lib/columnTypes.ts`. A new type is one entry there; it needs UI work only if no existing editor fits.
- Values stay text (tags and lists are JSON arrays). A chosen type lives in `cb_column_types`, so changing it rewrites nothing. A value that doesn't fit is shown as it is, marked, and sorts last.
- Defaults: built-in columns (status, due, notes and so on), the old sheets' types for imported columns, and each feed field's own type. Feed column types can't be changed.
- Imported columns the app can't write back stay read-only, whatever their type.
- Markdown renders with `marked`, cleaned by DOMPurify. Images are dropped.
- Columns are narrower: they size to their content, and long values are capped and cut off.

## Evidence

`node --test test/columnTypes.test.mjs test/cellText.test.mjs test/feeds.test.mjs test/feeds-sync.test.mjs`, svelte-check and build pass. Editing, sorting, filtering and the dialogs were run at 390px against local PostgreSQL after the cutover script.

- Filters and sort are chips in one row (scrolls sideways on a phone). Tapping a chip or + Filter opens a small dialog.
