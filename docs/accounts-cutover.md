# Accounts cutover (Postgres)

With the Postgres backend the site has accounts (unless `ACCOUNTS_MODE=off`).
A database that already holds the single shared board (the legacy `board_*`
tables) gets a one-time **cutover**: everything on that board goes to one
owner account, as that account's first board, and the old tables are frozen.

The cutover runs **automatically when the app starts**, once, if all of these
hold:

- the legacy tables hold a board,
- no cutover has been recorded yet (`cb_cutover` is empty), and
- both `OWNER_EMAIL` and `AUTH_PASSWORD` are set on the app.

If `OWNER_EMAIL` isn't set, the app logs one warning and leaves the old board
alone; accounts work, but the old board isn't anyone's yet, and setting
`OWNER_EMAIL` later and restarting runs it then. Until the cutover has
created the owner account, nobody can sign up with `OWNER_EMAIL`.

`scripts/accounts.mjs` still exists for checking (`status`), a dry run
(`migrate`), running it by hand (`migrate --apply`), and rolling back.

Read the whole page before deploying this to a database with a board in it.

## What the cutover does

In one database transaction:

1. Takes an advisory lock, so two runs never overlap. Several app instances
   starting at once, or an operator running the command at the same time,
   are serialized: one applies, the others find it done and change nothing.
2. Creates the `cb_*` tables if they're missing. The legacy `board_*` tables
   are never altered or emptied.
3. Locks the four legacy tables against writes (`share row exclusive`).
   Running instances of the old version can still read; their writes wait
   for the transaction.
4. Creates the owner account from `OWNER_EMAIL` (normalized: NFKC, trimmed,
   lower-case, printable ASCII only), with `AUTH_PASSWORD` hashed with scrypt
   in this process. The password is never printed, logged, stored in plain
   text or copied anywhere else, and `AUTH_PASSWORD` isn't changed.
5. Creates the owner's board (its id is the owner's account id) and copies
   every item, string, file (bytes and metadata) and meta row, including the
   `seeded` marker, onto it, with the same ids and timestamps.
6. Verifies the copy: every column of every row, in both directions, with
   file bytes compared by MD5 and length. Any difference aborts the whole
   transaction.
7. Pins the owner (`cb_cutover`: owner account, normalized email, counts)
   and installs triggers that refuse every write to the legacy tables.

If anything fails, nothing is committed, the old board stays as it was, and
the app starts with accounts but without the old board on anyone's account.
Check the log and `status`.

**Pinned owner.** Once applied, it never runs again: no second owner, no
reassignment, no password reset, even with a different `AUTH_PASSWORD` or a
restart. A different `OWNER_EMAIL` is refused by the command and ignored at
start-up. A database index allows only one owner account. Accounts that
signed up before the cutover are kept as they are.

**What it never prints:** the owner's email, any password or hash, board
text. Output is counts and states only.

## Inputs

They are read where the app runs, so the values never leave that
environment:

| Variable | |
| --- | --- |
| `DATABASE_URL` | The app's database (already set). |
| `AUTH_PASSWORD` | Already set. Becomes the owner's password, hashed. At most 200 characters, the most sign-in accepts: a longer one is refused before anything changes (the message never includes it). Shorten it, and check you can sign in with it, before deploying. |
| `OWNER_EMAIL` | Add it as a variable on the app service. Server-side only; never commit it. |
| `PGSSL` | As for the app. |

To run the command on Railway, use a shell inside the app service (for
example `railway ssh`). Don't use `railway run` on your own computer for
this: it copies the service's variables, `AUTH_PASSWORD` included, to your
machine.

## Procedure

1. **Back up.** Take a database backup (Railway's Postgres backups, or
   `pg_dump -Fc` from inside the project network) and confirm it can be
   listed with `pg_restore --list`. The backup holds the whole board: keep
   it private.
2. **Check `AUTH_PASSWORD`** is at most 200 characters, and **add
   `OWNER_EMAIL`** to the app service before deploying this version. (Without
   it, the deploy turns accounts on but leaves the old board unowned.)
3. **Optional dry run** (read-only transaction, creates nothing), from a
   shell in the app service, before deploying:

   ```bash
   npm run accounts -- status
   npm run accounts -- migrate
   ```

   Check the counts (items, strings, files, file bytes, seeded) against
   what you expect. `itemsWithMissingFile` counts items that already point
   at a missing upload; they are copied as they are.
4. **Deploy.** The first instance to start runs the cutover. Writes through
   instances of the old version that are still running fail with an error
   from that moment (nothing is silently lost); expect a short window.
5. **Check:**

   ```bash
   npm run accounts -- status
   ```

   It should say `complete (legacy tables frozen)`, `OWNER_EMAIL matches`
   and `legacy fence triggers: 4 of 4`. Then sign in with `OWNER_EMAIL` and
   the existing password: the board, strings, photos and files are all
   there, as your first board. Old sign-in cookies, `API_KEY` and
   `MCP_API_KEY` no longer work: make new MCP credentials on the Account page
   and update clients. Then `MCP_API_KEY` and `API_KEY` can be removed from
   the service.
6. **Shared browsers:** follow "Browser caches" below on every browser that
   opened the board before the cutover and that anyone else uses.

To deploy this version **without** accounts, set `ACCOUNTS_MODE=off` first;
nothing is created or moved while it's off.

## Browser caches

Before the cutover, downloads (`/api/files/:id`, photos included) were sent
with `Cache-Control: private, max-age=31536000, immutable`. A browser that
viewed the board may keep those responses for up to a year and answer that
exact URL **from its cache, without asking the server**. The server can't
reach into a browser, so after the cutover:

- Board downloads use new paths, `/api/v2/boards/:board/files/:id` (and
  `/api/v2/files/:id` for the default board), always sent with `no-store`
  (errors included). The app never links to the old path, and the server
  answers it with 404, but an old cached copy can still answer it in a
  browser that kept one.
- Sign-in, sign-up and sign-out responses carry `Clear-Site-Data: "cache"`,
  which tells the browser to drop this site's cache. Chromium does this
  (checked in `test/accounts-browser.mjs`: a pre-cutover download answered
  from cache before sign-in, refused after it). Other browsers may ignore
  it, and it works only over HTTPS (or on localhost).

**Cleanup for a shared browser** (one that viewed the old board and that
someone else uses or will use):

1. Open the site and sign in once as the owner (this sends the cache-clear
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
   accepted with accounts, so they need no cleanup beyond step 2.

Until step 2 is done in a browser that skipped step 1, anyone using it who
knows an old file URL could still open the cached copy of that file.

## Concurrency and mixed versions

- **Writes during the cutover:** a write that commits before the table lock
  is copied; a write that arrives during the transaction waits for it, then
  hits the freeze and fails with an error. None is acknowledged and lost
  (the test suite checks this with writes running while two instances start).
- **Old instances after the cutover:** they keep serving reads of the frozen
  legacy board; their writes fail, until they are replaced.
- **Several new instances starting at once:** serialized by the advisory
  lock; one applies, the rest find it done.

## Upgrading from the account-keyed release

The previous release (invite-only accounts, one board per account) stored
board rows by account. At start-up this version gives every such account a
board named "My board" whose id is the account id, with the account as
owner, and re-keys the rows to that board. It runs once, in one transaction
under the same advisory lock, and changes nothing afterwards. Sessions, MCP
credentials, passwords and the pinned cutover are kept. Invites are no
longer used; the old `cb_invites` table is left in place, unread.

## Rollback

Rollback puts the legacy board back in service **as it was at the cutover**.
Nothing done with accounts is merged back: the owner's later edits, other
accounts, their boards, members, codes and credentials stay in the `cb_*`
tables, untouched. There is no tested way to carry post-cutover edits back to
the legacy board, so don't count on one.

1. Set `ACCOUNTS_MODE=off` and let the app redeploy. Accounts keep a "ready"
   answer for up to 15 seconds, so do this first.
2. See what would be left behind (read-only):

   ```bash
   npm run accounts -- rollback
   ```

   It reports, per table, how many owner rows differ from the legacy board,
   and how many other accounts lose access while rolled back.
3. Unfreeze:

   ```bash
   npm run accounts -- rollback --apply
   ```

   The legacy tables accept writes again; `cb_*` is kept.

A rollback is never undone automatically: the cutover row stays, so later
starts (even with accounts back on and `OWNER_EMAIL` set) don't re-freeze
the legacy tables.

**Going forward again** after a rollback: `migrate --apply`, by hand,
re-freezes only if the legacy board and the owner's copy are still identical
(nothing written on either side since). If they differ it refuses and
changes nothing; decide by hand which side to keep, with a fresh backup
first. Then remove `ACCOUNTS_MODE=off`.

**Last resort:** restore the backup from step 1 into a new database and
point `DATABASE_URL` at it. That loses everything written after the backup.

## What accounts don't do

- Only Postgres. With the file or Supabase backend, `ACCOUNTS_MODE=on`
  serves 503 rather than run with partial isolation.
- No teams, OAuth, password reset or email verification. A forgotten
  password needs an operator. Sharing is by board, with share codes.
- MCP credentials reach only the account's default board.
- Rate limits are per app process (in memory). With several instances each
  counts on its own.
- Sign-up is open and there is no storage quota per account. Anyone who can
  reach the site can make an account and upload up to `MAX_UPLOAD_MB` per
  file.
