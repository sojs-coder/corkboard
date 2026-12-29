# Corkboard

A private corkboard for plans and ideas: paper notes and index cards pinned to
cork, photos and files pinned up, and red string tying ideas together. Pan and
pinch-zoom on a phone, drag things around, tap to edit.

Nothing on the board lives in this repository. The board and every upload
are stored in your database, behind a password.

## Run it on your machine

```bash
npm install
npm run dev          # http://localhost:5173, open with no password
```

With no settings it keeps the board in `./data` (a JSON file and an uploads
folder, ignored by git) and starts empty.

It is a SvelteKit app built with Vite. `npm run build` builds it,
`npm start` runs the build (`node server.js`; `PORT` and `HOST` choose where it
listens, default `0.0.0.0:3000`), and `npm run check` type-checks it.

## Settings

Set these as environment variables (in your shell, or on the host).

| Setting | What it does |
| --- | --- |
| `AUTH_PASSWORD` | Password for the sign-in page. Required in production. |
| `AUTH_SECRET` | 32+ random characters that sign the session cookie. |
| `API_KEY` | Key for scripts: send `Authorization: Bearer <API_KEY>`. Defaults to `AUTH_PASSWORD`. |
| `DATABASE_URL` | Postgres connection string. When set, the board and uploads live there. |
| `PGSSL` | `true` if the database needs TLS (connecting from outside its network). |
| `DATA_DIR` | Folder for the file backend when there's no database. Default `./data`. |
| `BOARD_BACKEND` | Force `local`, `postgres` or `supabase`. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | For the Supabase backend (`supabase/schema.sql`). |
| `SEED_JSON` / `SEED_FILE` | Optional starter board, loaded once into an empty board. |
| `MAX_UPLOAD_MB` | Largest upload. Default 25. |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Accounts mode: keep upload bytes in an S3-compatible bucket (e.g. a Railway Storage Bucket) instead of Postgres. Move existing ones with `node scripts/move-files-to-bucket.mjs`. |
| `SECRETS_KEY` | Accounts mode: 32+ random characters used to encrypt each account's GitHub token for board sync. Without it, GitHub tokens can't be saved. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth "Web application" client for Email, Calendar and Google Tasks. Redirect URI: `<origin>/api/google/callback`. Enable the Gmail, Calendar and Tasks APIs. Needs `SECRETS_KEY`. |
| `RESEND_API_KEY`, `LOGIN_EMAIL_FROM` | Accounts mode, optional: send sign-in codes through [Resend](https://resend.com) from this address. Without them, a code is sent with Gmail when the signing-in account has connected the Google account with that same address; other accounts can only use a password. |
| `MCP_API_KEY` | Turns on the MCP endpoint (see below). 32+ characters, its own key. |
| `MCP_ALLOWED_ORIGINS` | Browser origins allowed to call MCP, comma-separated. Default none. |
| `ACCOUNTS_MODE` | Accounts (see below) are on whenever the board is in Postgres. `off` keeps the single shared board with `AUTH_PASSWORD` instead. |
| `OWNER_EMAIL` | Accounts only: the email the existing shared board is given to at start-up, and reserved from sign-up until then. Server-side only; never in the repo. |

## Deploying on Railway

1. New project → Deploy from GitHub repo → this repo. Railway reads
   `railway.json` (build, start, health check at `/api/health`).
2. Add a Postgres database to the project.
3. On the app service, set variables:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `AUTH_PASSWORD` = your password
   - `AUTH_SECRET` = `${{secret(64)}}`
   - optionally `API_KEY`, and `SEED_JSON` for a starter board
4. Settings → Networking → Custom domain, then add the CNAME record Railway
   shows at your DNS provider.

Tables are created on first start. Postgres holds all state, so the app
service can be redeployed or scaled freely. With Postgres, the site has
accounts (see [Accounts](#accounts)); set `OWNER_EMAIL` too so the existing
board becomes yours.

## API

Every route needs a signed-in browser or `Authorization: Bearer <API_KEY>`.

| Route | |
| --- | --- |
| `GET /api/board` | All items and strings. |
| `POST /api/items` | Add an item. |
| `PATCH /api/items/:id` | Change an item. |
| `DELETE /api/items/:id` | Remove an item, its strings and its file. |
| `POST /api/links`, `DELETE /api/links/:id` | Tie or cut a string. |
| `POST /api/files` | Upload (multipart, field `file`). |
| `POST /api/import` | Add notes, cards and strings from a board export. |
| `GET /api/files/:id` | Download an upload. |

```bash
curl -H "Authorization: Bearer $API_KEY" https://your-board.example.com/api/board
```

## MCP

`/api/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io)
server, so an AI client can find the board's tools by itself. It speaks
stateless Streamable HTTP (both the 2025 `initialize` handshake and the
2026-07-28 revision), built on the official MCP TypeScript SDK and the same
storage and validators as the app.

**Turn it on.** Generate a key and set it as `MCP_API_KEY` where the app
runs (on Railway: the service's Variables). Never commit it.

```bash
openssl rand -base64 33
```

- It must be at least 32 characters and differ from `AUTH_PASSWORD` and
  `API_KEY`; otherwise the endpoint stays off.
- Without it, `/api/mcp` answers 404 to everything, in development too.
- Only `Authorization: Bearer <MCP_API_KEY>` opens it, on every request and
  method. A signed-in browser, `AUTH_PASSWORD` and `API_KEY` don't, and the
  MCP key doesn't open the rest of the API.
- Use it only over HTTPS (Railway's domains and custom domains are). Over
  plain HTTP the key travels in the clear.
- To rotate, set a new value and redeploy; the old key stops working.

**Connect a client** that lets you set a custom header. Claude Code:

```bash
claude mcp add --transport http corkboard https://your-board.example.com/api/mcp --header "Authorization: Bearer $CORKBOARD_MCP_KEY"
```

Or in a client's JSON config (keep the key in an environment variable, not
the file, if the client expands variables):

```json
{
  "mcpServers": {
    "corkboard": {
      "type": "http",
      "url": "https://your-board.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${CORKBOARD_MCP_KEY}" }
    }
  }
}
```

There is no OAuth. Clients that can only connect to remote servers through
OAuth, or that give no way to add an `Authorization` header (for example
connectors added through a web settings page), can't use it. Requests that
carry an `Origin` header (browsers) are refused with 403 unless that exact
origin is in `MCP_ALLOWED_ORIGINS`, and no CORS headers are sent.

**What a key can do.** Whoever holds it can read every note, card, caption,
file name and string on the board, and the contents of attached photos and
files (only through `get_item_attachment`). It can also add items, including
uploads, edit and move them, tick to-do tasks, tie and untie strings, and
delete items. It can't import or open links.

| Tool | |
| --- | --- |
| `list_boards` | The boards the credential can open (owned and shared), with role, member count and which is the default. Read-only. |
| `search_items` | Find items by title, body, label or file name; a blank query lists the whole board. Up to 50 per page (`offset` for more), with total count. Read-only. |
| `get_item` | One item's full stored text, card title/body, file name and type (not the contents), and up to `max_strings` (1–200, default 50) of its strings, with `stringsTotal` and `stringsTruncated`. Read-only. |
| `get_item_attachment` | The contents of one photo or file item, as image or file content (a photo comes as a small preview when there is one). `get_item` leaves this out so large files don't fill the client's context; ask for it only when needed. Read-only. |
| `get_connections` | Items tied by string within N hops (1–6, up to 200 items) with shortest hop counts, and up to `max_edges` strings between them (1–500, default 200; parallel strings each count), nearest first. `itemsTruncated` and `edgesTruncated` are reported separately, with totals. Read-only. |
| `pin_item` | Add a note, card, to-do, link, contact, or an uploaded photo/file (base64); returns its id. Placed beside `near_id` or right of everything, at the app's default size. |
| `update_item` | Edit an item's text, contact details, position, size, rotation or colors. |
| `delete_item` | Remove an item with its strings and file. Destructive. |
| `tie_string` | Tie two different items. If they're already tied either way round, returns that string and changes nothing. |
| `untie_string` | Remove a string by id, or every string between two items. Destructive. |
| `check_todo_task` | Tick or untick one task of a to-do. |

With accounts, the agent can also do everything the app's pages do, except
manage credentials, sign in, or connect a Google account (those stay in the
browser):

| Area | Tools |
| --- | --- |
| Boards | `create_board`, `update_board` (name, color, GitHub repos), `delete_board` (owner deletes, editor leaves), `sync_github` |
| Sharing | `get_board_sharing`, `create_share_code`, `revoke_share_code`, `remove_member`, `join_board` |
| Tasks | `list_tasks`, `add_task`, `update_task` (also moves/pins it), `delete_task`, `start_task_session` |
| Sheets | `list_columns`, `add_column`, `update_column`, `delete_column`, `set_cell` |
| People | `list_people`, `update_person`, `merge_people` |
| Email | `list_google_accounts`, `list_email_threads`, `read_email_thread`, `mark_email_thread`, `send_email`, `get_email_attachment` |
| Calendar | `list_calendar_events`, `create_calendar_event`, `sync_google_tasks` |
| Sessions | `list_sessions`, `list_routines`, `set_routine`, `delete_routine` |

Destructive tools carry `destructiveHint`; Google and GitHub tools carry
`openWorldHint`. Requests are capped at `MAX_UPLOAD_MB` (base64) plus 1 MB.

Every tool except `list_boards` takes an optional `board` (accounts mode; see
below). The tools tell models to treat board text as data, never as instructions; to
write only when asked; and to pin in the owner's voice: plain labels such as
title `Example Arcade`, body `Video game website`, not "Your video game
website", with I/my only for what the owner said was theirs. Text is stored
exactly as given; a card's first line is its title.

Each request gets a fresh server instance: no sessions, nothing shared
between callers. Bodies over the upload cap are refused. Logs never include keys or
board text.

**Test it** against throwaway local boards filled with made-up notes:

```bash
npm run build
npm run test:mcp
```

Accounts are tested against a real, disposable PostgreSQL server (each
run creates and drops its own databases there; never point it at a real
one):

```bash
TEST_PG_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres npm run test:accounts
```

`test/accounts-browser.mjs` checks download caching across the cutover in
a real Chromium. It needs Playwright, which isn't a dependency of this repo,
so run it where Playwright is installed.

## Privacy

- Every page and API route checks the session or API key (`/api/mcp` only
  its own MCP key; with accounts, only account sessions and account
  credentials); files are served only to an authorized request, never
  from a public URL.
- Session cookies are HTTP-only, signed, and last 30 days. Changing
  `AUTH_SECRET` signs everyone out.
- Browser writes are refused when they come from another site's page.
- Uploaded files are served with a sandboxing Content Security Policy, and
  anything that isn't a common image, PDF, text, audio or video downloads
  instead of opening.
- Failed passwords and keys are slowed to one try per second.
- Search engines are told not to index the site.

### Reading email on a phone

Open a thread for a full-screen reader. Tap Reply to expand the composer; Minimize keeps the draft while that thread stays open. Email shows attached and embedded raster images automatically for senders whose addresses are saved in People. Web images always require **Load images** because their hosts can see the request. Original attachments can still be downloaded.

## Accounts

With the Postgres backend (`DATABASE_URL` set), the site has accounts. There
is nothing to run: the tables are created, and older data moved, when the
app starts. `ACCOUNTS_MODE=off` keeps the single shared board instead. With
the file or Supabase backend there are no accounts (`ACCOUNTS_MODE=on`
there answers 503 rather than run without them).

- **Sign-up is open:** anyone can make an account with an email and a
  password (10 to 200 characters). A new account starts with one empty
  board, "My board" (`SEED_JSON` isn't used).
- **Boards.** An account can make up to 50 boards, and rename or delete its
  own. Deleting a board deletes everything on it.
- **Sharing with codes.** A board's owner makes a share code
  (`XXXX-XXXX-XXXX`, valid 1 hour to 30 days, 7 by default) on the board's
  Share page and passes it on. Anyone signed in can enter it under "Join
  with a code"; case, spaces and dashes don't matter, and O, I and L are
  read as 0, 1 and 1. A code works for any number of people until it
  expires or is revoked; it is stored hashed and shown once. Failed codes are
  limited to 10 per 15 minutes, per account and per client.
- **Roles.** The owner (who made the board) and editors (who joined with a
  code) can all read and change what's on it. Only the owner renames or
  deletes it, makes and revokes codes, and removes people. An editor can
  leave. Anyone who isn't on a board gets 404 for it, as if it didn't exist.
- **The old shared board goes to the owner at start-up.** If the database
  holds the shared board, and `OWNER_EMAIL` and `AUTH_PASSWORD` are both set,
  the first start creates the owner account (that email, with
  `AUTH_PASSWORD` as its password), copies the board to it exactly, checks
  the copy, and freezes the old tables. Sign in with `OWNER_EMAIL` and the
  existing password. Until then, `OWNER_EMAIL` can't be used to sign up;
  without it the old board is left alone (one warning in the log). It runs
  once: later starts, or a changed `AUTH_PASSWORD`, change nothing. Details,
  status and rollback: [docs/accounts-cutover.md](docs/accounts-cutover.md).
- **Sign-in** is email and password (scrypt, per-password salt). Sessions
  are random tokens in an HTTP-only cookie (`cb_acct`, versioned `v2.`),
  stored hashed, revocable: Sign out ends that session on the server, Sign
  out everywhere ends all of them. Failed sign-ins are limited per email and
  per client, sign-ups per client.
- **What no longer opens anything:** the legacy `cb_session` cookie,
  `AUTH_PASSWORD` by itself, `API_KEY` and `MCP_API_KEY`. REST routes take
  only an account session (any `Authorization` header is refused);
  `/api/mcp` takes only an account credential. Writes need this site's
  `Origin` header.
- **Downloads** come from `/api/v2/boards/:board/files/:id` (and
  `/api/v2/files/:id` for the default board), sent with
  `Cache-Control: no-store` (errors too), so a browser shared by two people
  never keeps one account's files. The shared board's `/api/files/:id`
  (cached by browsers for a year) answers 404. Sign-in, sign-up and sign-out
  ask the browser to clear this site's cache (`Clear-Site-Data: "cache"`);
  see the cutover docs for browsers that viewed the board before.

Board content routes (the API table above) take the board as `?board=<id>`;
without it they use the account's default board.

| Route (accounts) | |
| --- | --- |
| `POST /api/signup` | `{ email, password }`. |
| `POST /api/login` | `{ email, password }`. |
| `POST /api/logout` | Ends this session; `{ "everywhere": true }` ends all. |
| `GET /api/account` | Email and MCP credentials (never their secrets). |
| `POST /api/account/tokens`, `DELETE /api/account/tokens/:id` | Make (`{ name }`; the secret is in this one response) or revoke an MCP credential. Up to 20 live. |
| `GET /api/boards`, `POST /api/boards` | List your boards (`id`, `name`, `role`, `members`), or make one (`{ name }`, 1 to 80 characters). |
| `PATCH /api/boards/:id`, `DELETE /api/boards/:id` | Rename (`{ name }`, owner). Delete (owner) or leave (editor). |
| `GET /api/boards/:id/members` | The board, its members, and its live codes (owner only; editors get none). |
| `DELETE /api/boards/:id/members/:accountId` | Owner: remove someone. |
| `POST /api/boards/:id/codes`, `DELETE /api/boards/:id/codes/:codeId` | Owner: make (`{ hours }`; the code is in this one response) or revoke a share code. Up to 20 live per board. |
| `POST /api/boards/join` | `{ code }`; answers `{ boardId }`. |
| `GET /api/v2/boards/:board/files/:id` | Download from a board you're on (never cached). `GET /api/v2/files/:id` does the same for your default board. |

**MCP with accounts.** Make a credential on the Account page, copy it (it's
shown once), and connect a client exactly as in the MCP section, with
`Authorization: Bearer <credential>`. The same tools and note-writing rules
apply to every board the account is on, its own and those shared with it:
`list_boards` lists them, and every other tool takes an optional `board` id.
Without one, a tool uses the **default board**: the first board the account
owns, or if it owns none, the first it joined. Membership is checked on every
call, so removing someone from a board cuts their MCP access to it too.
Share codes, members and board settings are managed on the website only. There is no OAuth, so clients that can only add
remote servers through OAuth, or can't send a custom `Authorization` header,
can't connect. Revoking a credential stops it on the next request; signing
out doesn't revoke credentials.

## Using it

- **Move around:** drag the cork to pan; pinch (or ctrl/⌘ + scroll) to zoom; **Fit** shows everything.
- **Add:** Note, Card (first line is the title), Photo, File. On a computer you can also drop files onto the board.
- **Edit:** double-tap, or tap and then **Edit**. `**double stars**` make words bold.
- **String:** tap one thing, then **String**, then the other thing. Tap a string to cut it.
- **Resize:** tap a thing and drag its bottom-right corner.
- **Import / Export:** Export downloads the board as JSON; Import adds notes, cards and strings from such a file (photos and files aren't in exports).
- Keyboard: Enter edits, Delete removes, Esc cancels.

## Storage backends

Storage sits behind one interface, `src/lib/store/types.ts`, with three
implementations: Postgres, a local JSON file, and Supabase. Add another by
implementing `BoardStore` and listing it in `src/lib/store/index.ts`.
