# Accounts cutover (Postgres)

Turning on `ACCOUNTS_MODE` for a board that already has data is a one-time,
manual cutover. It gives everything on the existing board to one owner
account and freezes the old tables. Nothing runs it on merge, deploy or
start-up; a person runs `scripts/accounts.mjs` by hand.

Read the whole page before starting, and have someone review the plan before
any production step.

## What `migrate --apply` does

In one database transaction:

1. Takes an advisory lock, so two runs never overlap (the second waits, then
   finds the work done and changes nothing).
2. Creates the `cb_*` tables if they're missing. The legacy `board_*` tables
   are never altered or emptied.
3. Locks the four legacy tables against writes (`share row exclusive`).
   Running app instances can still read; their writes wait for the
   transaction.
4. Creates the owner account from `OWNER_EMAIL` (normalized: NFKC, trimmed,
   lower-case, printable ASCII only), with `AUTH_PASSWORD` hashed with scrypt
   in this process. The password is never printed, logged, stored in plain
   text or copied anywhere else, and `AUTH_PASSWORD` isn't changed.
5. Copies every item, string, file (bytes and metadata) and meta row,
   including the `seeded` marker, to the owner, with the same ids and
   timestamps.
6. Verifies the copy: every column of every row, in both directions, with
   file bytes compared by MD5 and length. Any difference aborts the whole
   transaction.
7. Pins the owner (`cb_cutover`: owner account, normalized email, counts)
   and installs triggers that refuse every write to the legacy tables.

If anything fails, nothing is committed. Accounts mode serves only once
step 7 has committed.

**Pinned owner.** Once applied, running it again changes nothing: no second
owner, no reassignment, no password reset, even with a different
`AUTH_PASSWORD`. A different `OWNER_EMAIL` is refused. A database index
allows only one owner account.

**What it never prints:** the owner's email, any password or hash, board
text. Output is counts and states only.

## Inputs

Run the command where the app runs, so the values never leave that
environment:

| Variable | |
| --- | --- |
| `DATABASE_URL` | The app's database (already set). |
| `AUTH_PASSWORD` | Already set. Becomes the owner's password, hashed. At most 200 characters, the most sign-in accepts: a longer one is refused by both the dry run and `--apply` before anything changes (the message never includes it). Shorten it, and check you can sign in with it, before the cutover. |
| `OWNER_EMAIL` | Add it as a variable on the app service. Server-side only; never commit it. |
| `PGSSL` | As for the app. |

On Railway, run commands in a shell inside the app service (for example
`railway ssh`). Don't use `railway run` on your own computer for this: it
copies the service's variables, `AUTH_PASSWORD` included, to your machine.

## Procedure

1. **Back up.** Take a database backup (Railway's Postgres backups, or
   `pg_dump -Fc` from inside the project network) and confirm it can be
   listed with `pg_restore --list`. The backup holds the whole board:
   keep it private.
2. **Deploy this version with `ACCOUNTS_MODE` unset.** It behaves exactly
   as before. Add `OWNER_EMAIL` to the app service.
3. **Dry run** (read-only transaction, creates nothing):

   ```bash
   npm run accounts -- status
   npm run accounts -- migrate
   ```

   Check the counts (items, strings, files, file bytes, seeded) against
   what you expect. `itemsWithMissingFile` counts items that already point
   at a missing upload; they are copied as they are.
4. **Announce a short write freeze.** From the next step until accounts mode
   is live, the old app can still show the board but can't save changes
   (they fail with an error, nothing is silently lost).
5. **Apply:**

   ```bash
   npm run accounts -- migrate --apply
   npm run accounts -- status
   ```

   `status` should say `complete (legacy tables frozen)`, `OWNER_EMAIL
   matches` and `legacy fence triggers: 4 of 4`.
6. **Turn it on:** set `ACCOUNTS_MODE=on` on the app service and let it
   redeploy.
7. **Check:** sign in with `OWNER_EMAIL` and the existing password; the
   board, strings, photos and files are all there. Old sign-in cookies,
   `API_KEY` and `MCP_API_KEY` no longer work: make new MCP credentials on
   the Account page and update clients. Then `MCP_API_KEY` and `API_KEY` can
   be removed from the service.
8. **Shared browsers:** follow "Browser caches" below on every browser that
   opened the board before the cutover and that anyone else uses.

## Browser caches

Before the cutover, downloads (`/api/files/:id`, photos included) were sent
with `Cache-Control: private, max-age=31536000, immutable`. A browser that
viewed the board may keep those responses for up to a year and answer that
exact URL **from its cache, without asking the server**. The server can't
reach into a browser, so after the cutover:

- Account downloads use a new path, `/api/v2/files/:id`, always sent with
  `no-store` (errors included). The app never links to the old path, and
  the server answers it with 404 in accounts mode, but an old cached copy can
  still answer it in a browser that kept one.
- Sign-in, sign-up and sign-out responses carry `Clear-Site-Data: "cache"`,
  which tells the browser to drop this site's cache. Chromium does this
  (checked in `test/accounts-browser.mjs`: a pre-cutover download answered
  from cache before sign-in, refused after it). Other browsers may ignore
  it, and it works only over HTTPS (or on localhost).

**Cleanup for a shared browser** (one that viewed the old board and that
someone else uses or will use):

1. Open the board and sign in once as the owner (this sends the cache-clear
   header), then sign out with **Sign out** (sends it again and ends the
   session on the server).
2. Then clear the site's data in the browser itself, which works whatever
   the browser supports: in Chrome or Edge, the site information icon by the
   address → Site settings → Delete data; in Firefox, the padlock →
   Clear cookies and site data; in Safari, Settings → Privacy → Manage
   Website Data → remove the site. Clearing "cached images and files" for
   all time also works.
3. If a session might still be open somewhere else, use **Sign out
   everywhere** on the Account page. Old `cb_session` cookies are never
   accepted in accounts mode, so they need no cleanup beyond step 2.

Until step 2 is done in a browser that skipped step 1, anyone using it who
knows an old file URL could still open the cached copy of that file.

## Concurrency and mixed versions

- **Writes during the cutover:** a write that commits before the table lock
  is copied; a write that arrives during the transaction waits for it, then
  hits the freeze and fails with an error. None is acknowledged and lost
  (the test suite checks this with writes running throughout).
- **Old instances after the cutover:** they keep serving reads of the frozen
  legacy board; their writes fail. This is the window between steps 5 and 6.
- **New instances before the cutover** (`ACCOUNTS_MODE=on` too early):
  every route answers 503. They start serving within seconds of the cutover
  committing, without a restart.
- **Two operators running apply at once:** serialized by the advisory lock;
  one applies, the other reports `already applied`.

## Rollback

Rollback puts the legacy board back in service **as it was at the cutover**.
Nothing done in accounts mode is merged back: the owner's later edits, other
accounts, their boards, credentials and invites stay in the `cb_*` tables,
untouched, but unused. There is no tested way to carry post-cutover edits
back to the legacy board, so don't count on one.

1. Set `ACCOUNTS_MODE` to `off` (or remove it) and let the app redeploy.
   Accounts mode keeps a "ready" answer for up to 15 seconds, so do this
   first.
2. See what would be left behind (read-only):

   ```bash
   npm run accounts -- rollback
   ```

   It reports, per table, how many owner rows differ from the legacy board,
   and how many other accounts lose access.
3. Unfreeze:

   ```bash
   npm run accounts -- rollback --apply
   ```

   The legacy tables accept writes again; `cb_*` is kept.

**Going forward again** after a rollback: `migrate --apply` re-freezes only
if the legacy board and the owner's copy are still identical (nothing
written on either side since). If they differ it refuses and changes
nothing; decide by hand which side to keep, with a fresh backup first.

**Last resort:** restore the backup from step 1 into a new database and
point `DATABASE_URL` at it. That loses everything written after the backup.

## What accounts mode does not do

- Only Postgres. With the file or Supabase backend, `ACCOUNTS_MODE=on`
  serves 503 rather than run with partial isolation.
- No sharing between accounts, teams, OAuth, password reset or email
  verification. A forgotten password needs an operator.
- Rate limits are per app process (in memory). With several instances each
  counts on its own.
- No storage quota per account; invites are the gate.
