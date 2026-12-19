# Corkboard

A private corkboard for plans and ideas: paper notes and index cards pinned to
cork, photos and files pinned up, and red string tying ideas together. Pan and
pinch-zoom on a phone, drag things around, tap to edit.

Nothing on the board lives in this repository. The board and every upload
are stored in your database, behind a password.

## Run it on your machine

```bash
npm install
npm run dev          # http://localhost:3000, open with no password
```

With no settings it keeps the board in `./data` (a JSON file and an uploads
folder, ignored by git) and starts empty.

## Settings

Copy `.env.example` to `.env.local` and fill in what you need.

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

## Privacy

- Every page and API route checks the session or API key; files are served
  only to an authorized request, never from a public URL.
- Session cookies are HTTP-only, signed, and last 30 days. Changing
  `AUTH_SECRET` signs everyone out.
- Browser writes are refused when they come from another site's page.
- Uploaded files are served with a sandboxing Content Security Policy, and
  anything that isn't a common image, PDF, text, audio or video downloads
  instead of opening.
- Failed passwords and keys are slowed to one try per second.
- Search engines are told not to index the site.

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
