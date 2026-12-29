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

### Emergency disable and reactivation

Run `rollback.sql` as the application database role. It disables the table feature and the projection work in the database without taking DDL locks on the source; no redeploy is required. It waits briefly for in-flight table mutations. If that lock times out, the disable has not happened; verify the database state is not disabled, then drain or cancel the blocking table edit and retry. Confirm `cork_tables.release_state.mode` is `disabled`. Check that the table API returns 404 and that old screens and writes still work. Set both environment flags off at the next safe deploy. Do not drop either schema.

Legacy writes and edits already written back to legacy records stay live. Native rows, links and cells remain in the disabled schema, not in old screens. To reactivate, rehearse `cutover.mjs --resume --rehearse`, then run `cutover.mjs --resume` in the same maintenance window. It refreshes legacy projections under the source write freeze and keeps native IDs. It stops if a deleted source row has native cells or links, or an imported record changed owner or table type. Those cases need reviewed recovery, not automatic remapping. A failed resume leaves the feature disabled.

### Locks and checks

The source triggers project their own record. Task-to-item links and legacy custom column values derive from one MVCC snapshot of the committed projections; updating a column does not lock its cards. The app creates owners before adding cards and does not support transferring a populated project to a different owner. The guard refuses that change while table sync is live.

The initial gate checks all imported data before enabling features. After activation, run `parity.sql` inside a transaction with `set local corkboard.parity_scope='live'` so native cells, records and project shares don't count as migration drift. A trigger error aborts the source write that caused it; disable first if production writes start failing, then investigate.

`live-sync-test.mjs` checks concurrent mixed writers, two contact edits, native additions in live parity, database-side disable while a source write is in progress, and reactivation without changing native IDs.

Source deletes and merges stop with a conflict if they would discard a table-only cell or link. Project deletion is blocked if it would discard a native share. Account deletion is blocked if it would discard native table data. Do not work around these guards by dropping projection rows or disabling triggers. Leave the raw SQL reader roles unprovisioned for this rollout.
