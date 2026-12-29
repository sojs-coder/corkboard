# Table-first draft (local review only)

This draft adds a separate Postgres schema and a spreadsheet-first screen. It adds no automatic migration or production enablement. Run it only on a throwaway database:

1. Start Corkboard with `DATABASE_URL` pointing at that database so the existing accounts schema is initialized. Set `CORKBOARD_TABLES_DRAFT=on` for the review app.
2. Install `scripts/table-first/schema.sql` in that database, then sign in on `/tables-draft`. It supports custom tables and text columns, inline row/cell editing, up to eight filters, and sorting by a selected field. A new Quick note requires only note text; Project is optional. Use the keyboard microphone for dictation when available.
3. The account MCP tools list tables, run structured filtered queries, and edit records. The draft flag is off by default, including for MCP. The app route uses the account session; MCP uses the existing account bearer scope. No arbitrary SQL is accepted by either interface.

`Linked to` can find and add links between owned rows, including across tables. Project links use existing board membership. A Project view opens only rows shared into that Project and omits their private links and table labels. Row owners can remove a Project link. The table list remains private. The browser and MCP use the same membership and ownership checks, covered by `runtime-test.mjs` with a local app and database. The separate SQL-view fixture is a proof of row visibility for that limited view set, not a reason to grant production database access or enable an SQL editor.

## Backfill rehearsal

`backfill-test.mjs` and `verify.mjs` use fresh databases independently with `CORK_TABLES_DISPOSABLE=yes` and an absolute `CORK_TABLES_SOCKET` (the fixture port is 55441). The backfill copies rows, source identities, Project links, row links and selected business fields. It archives original row layout and custom per-person values without sharing those private values. Fixture file bytes stay untouched in the legacy store. Reruns preserve IDs against an unchanged source and rollback on a missing owner is tested. This is neither a reconciliation pass nor a claim that every legacy field has a working projection. Different source records with the same name remain distinct.

## Before any pilot or cutover

- Test the full project permission UX and check that existing People, Tasks and integrations have equivalent paths. The collaborator view in this draft is read-only.
- Add saved-only Google contact import into Corkboard (including saved UCSD contacts, no directory), with explicit ambiguous-identity handling and no provider writeback. Not implemented in this draft.
- Decide on dedicated transcription only after reviewing platform coverage and cost; no paid provider, key or background upload is added.
- Map all fields and attachment references, compare a full authorized rehearsal, confirm stop/retry and rollback steps, get independent review, then obtain separate permission for any live run.
