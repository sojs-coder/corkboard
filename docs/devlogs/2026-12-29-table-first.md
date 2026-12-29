# Table-first draft and rollout checklist

This remains an opt-in spreadsheet preview. Nothing runs a database migration at startup. The current board, People, Tasks, sync jobs and download handlers remain the production source. Raw SQL, Google saved-contact import, and dedicated transcription are off and are not part of this rollout.

## What carries forward

- Every source item and task keeps its source identity, timestamp and typed JSON payload. The grid maps the main fields and known custom cells without shortening their values. Use **Original and attachments** for the remaining nested values, nulls, metadata, and original dates. **Original columns** keeps types, choices and positions; **Original People fields** retains private account-specific values without merging same-named people or publishing their fields in a project.
- Every board string retains its ID, original two ends, direction and color. Parallel links and old self-links remain separate. A task-to-item link is a separate kind. Project views only show the links the account could see on the original project; both ends must still be visible there.
- Files keep the same composite board/file ID, metadata, byte length and physical storage. Board attachments, task files, file-typed fields and older DB-backed uploads go to the same authenticated, no-store board download route as before. That route checks current membership, including after revocation. The application does not copy bucket bytes, mint public URLs, or auto-fetch pasted attachment links.
- A board task is visible to current members of that board. A loose task is visible only to its owner. Imported values stay read-only on the draft so there is no competing writer while the old app owns them. New draft rows can be edited only when `CORKBOARD_TABLES_WRITE=on` is set explicitly.

## Rehearsal and acceptance

1. Locally, use disposable PostgreSQL and `CORK_TABLES_DISPOSABLE=yes` to run `backfill-test.mjs`, `verify.mjs`, and `runtime-test.mjs`. The last needs the built app and DB on loopback with both draft flags on. Tests cover duplicate links, exact JSON and private People data, board downloads through the old route, outsiders, revocation, snapshot rollback and failure on a missing link or owner.
2. Run `node scripts/table-first/rehearsal.mjs` to generate rollback-only SQL from the reviewed commit. Execute that SQL with `psql -XAtq -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate` on the verified primary in a bounded process. It refuses existing draft schemas, uses one repeatable-read snapshot, compares identities/fields/cells/access/links/files, emits aggregates only, and rolls back. Confirm `CLEAN|t|t` and check again in a separate read-only connection. No raw record values go into review or logs.
3. Verify private object lengths from the app environment with `CORKBOARD_VERIFY_OBJECT_STORAGE=yes node .../verify-object-storage.mjs`. It does read-only database queries and bounded HEADs to the same private objects, not file downloads or copies. Confirm the DB-backed count and object-backed count match the same inventory audit; any missing object, bad length, unavailable inventory, or source dangling reference is a stop. Verify downloaded bytes and authorization against the existing route in a disposable test, not with real users' file contents.
4. `parity.sql` is a gate, not a migration runner. A changed value or unmatched identity increments both relevant differences. Stop on any mismatch, timeout, unexpected schema, or loss of access. Never run plain `backfill.sql` against production by itself: it commits. Do not change the draft flag, production reads, or schema while investigating.

## Writable cutover

The app, MCP and the Google Tasks and GitHub sync jobs keep writing their own tables. Postgres triggers (`live-sync.sql`) write the table model in the same transaction, so no writer can be missed. Edits to imported rows in `/tables-draft` go through the app's own write paths. The app tables stay complete; retiring them is a separate, later change.

1. Merge and verify the deploy with both flags off. Keep a locked, restore-checked backup.
2. Rehearse: `node scripts/table-first/cutover.mjs --rehearse` piped to `psql -XAtq -v ON_ERROR_STOP=1` as the app database role. It ends in rollback.
3. Run it again without `--rehearse`. One transaction locks the source tables (writes wait, reads continue), copies, installs the triggers, runs `parity.sql` and commits only if every check passes.
4. Set `CORKBOARD_TABLES_DRAFT=on` and `CORKBOARD_TABLES_WRITE=on`, redeploy, then check health, access and parity.

Rollback: run `rollback.sql` (drops the triggers) and turn both flags off. No write is lost and nothing needs a restore. Rows that exist only in the table view (added rows, Quick notes, user columns) stay in `cork_tables` and are not shown by the old screens. Before a second cutover, export those rows and remove the `cork_tables` and `cork_read` schemas.

A trigger error aborts the write that caused it. If writes start failing after cutover, roll back first and investigate after.

`live-sync-test.mjs` runs the real app against a disposable database and checks full parity after cutover, app writes, table edits, deletes, account removal and concurrent writes, then checks rollback.
