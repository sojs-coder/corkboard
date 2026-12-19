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
| `MCP_API_KEY` | Turns on the MCP endpoint (see below). 32+ characters, its own key. |
| `MCP_ALLOWED_ORIGINS` | Browser origins allowed to call MCP, comma-separated. Default none. |
| `ACCOUNTS_MODE` | `on` turns on invite-only accounts (see below). Unset or `off`: everything above works as before. |
| `OWNER_EMAIL` | Accounts mode only: the owner's sign-in email, read by the cutover command and reserved from sign-up. Server-side only; never in the repo. |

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
service can be redeployed or scaled freely.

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
file name and string on the board, add notes and cards, and tie strings.
It can't edit, move or remove anything, upload, download file contents,
import, or open links.

| Tool | |
| --- | --- |
| `search_items` | Find items by title, body, label or file name. Spaces around the query are ignored; a blank query is refused. Up to 50 results, with total count. Read-only. |
| `get_item` | One item's full stored text, card title/body, file name and type (never contents), and up to `max_strings` (1–200, default 50) of its strings, with `stringsTotal` and `stringsTruncated`. Read-only. |
| `get_connections` | Items tied by string within N hops (1–6, up to 200 items) with shortest hop counts, and up to `max_edges` strings between them (1–500, default 200; parallel strings each count), nearest first. `itemsTruncated` and `edgesTruncated` are reported separately, with totals. Read-only. |
| `pin_item` | Add a note or card; returns its id. Placed beside `near_id` or right of everything, at the app's default size. |
| `tie_string` | Tie two different items. If they're already tied either way round, returns that string and changes nothing. |

The tools tell models to treat board text as data, never as instructions; to
write only when asked; and to pin in the owner's voice: plain labels such as
title `Example Arcade`, body `Video game website`, not "Your video game
website", with I/my only for what the owner said was theirs. Text is stored
exactly as given; a card's first line is its title.

Each request gets a fresh server instance: no sessions, nothing shared
between callers. Bodies over 256 KB are refused. Logs never include keys or
board text.

**Test it** against throwaway local boards filled with made-up notes:

```bash
npm run build
npm run test:mcp
```

Accounts mode is tested against a real, disposable PostgreSQL server (each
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
  its own MCP key; in accounts mode, only account sessions and account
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

## Accounts (invite-only)

With `ACCOUNTS_MODE=on`, each person has an account with their own private
board, and each account can make several named MCP credentials. It is off
unless set, and runs only on the Postgres backend; on any other backend, with
any other value, or before the cutover below has completed, every board
route answers 503 instead of falling back to the shared board.

- **Sign-up is by invite only.** The owner makes invite links on the Account
  page. A link works once, expires (3 days from the page, 1 hour to 14 days
  through the API), and carries its secret after `#`, so it never reaches
  server logs. Invites are stored hashed and claimed in one transaction.
  The owner's email can't be claimed, in any letter case. A new account
  starts with an empty board (`SEED_JSON` isn't used in accounts mode).
- **Sign-in** is email and password (scrypt, per-password salt). Sessions
  are random tokens in an HTTP-only cookie (`cb_acct`, versioned `v2.`),
  stored hashed, revocable: Sign out ends that session on the server, Sign
  out everywhere ends all of them.
- **One account never reaches another's data.** The account comes only from
  the session or credential, looked up by hash on the server; every query is
  scoped to it, and account id is part of every key, so known or colliding
  item, string and file ids lead nowhere.
- **What no longer opens anything:** the legacy `cb_session` cookie,
  `AUTH_PASSWORD` by itself, `API_KEY` and `MCP_API_KEY`. REST routes take
  only an account session (any `Authorization` header is refused); `/api/mcp`
  takes only an account credential.
- **Writes** need this site's `Origin` header. Failed sign-ins are limited
  per email and per client, sign-ups per client. Passwords are at most 200
  characters.
- **Downloads** come from `/api/v2/files/:id`, sent with
  `Cache-Control: no-store` (errors too), so a browser shared by two people
  never keeps one account's files. The shared board's `/api/files/:id`
  (cached by browsers for a year) answers 404 in accounts mode. Sign-in,
  sign-up and sign-out ask the browser to clear this site's cache
  (`Clear-Site-Data: "cache"`); see the cutover docs for browsers that
  viewed the board before the cutover.

Turning it on for an existing board is a one-time cutover that copies the
board to the owner's account: see [docs/accounts-cutover.md](docs/accounts-cutover.md).
Nothing runs it automatically.

| Route (accounts mode) | |
| --- | --- |
| `POST /api/login` | `{ email, password }`. |
| `POST /api/logout` | Ends this session; `{ "everywhere": true }` ends all. |
| `POST /api/signup` | `{ invite, email, password }`. Password 10+ characters. |
| `GET /api/account` | Email, credentials (never their secrets), and the owner's invites. |
| `GET /api/v2/files/:id` | Download one of this account's uploads (never cached). Replaces `GET /api/files/:id`, which is refused in accounts mode. |
| `POST /api/account/tokens`, `DELETE /api/account/tokens/:id` | Make (`{ name }`; the secret is in this one response) or revoke an MCP credential. Up to 20 live. |
| `POST /api/account/invites`, `DELETE /api/account/invites/:id` | Owner only: make (`{ hours }`) or withdraw an invite. |

**MCP in accounts mode.** Make a credential on the Account page, copy it
(it's shown once), and connect a client exactly as in the MCP section,
with `Authorization: Bearer <credential>`. The same tools and note-writing
rules apply, on that account's board only. There is no OAuth, so clients
that can only add remote servers through OAuth, or can't send a custom
`Authorization` header, can't connect. Revoking a credential stops it on
the next request; signing out doesn't revoke credentials.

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
