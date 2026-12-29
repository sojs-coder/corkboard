# Data feed columns and rows

A table can now take data from a feed instead of typing. Stacked on the compact table view.

## Model

A source (`src/lib/accounts/feeds/sources.ts`) can do two things:

- **Column:** look each row's key up (its name, or a chosen column) and show one value.
- **Rows:** turn each feed entry into a row and keep it in step.

| Source | Column values | Rows | Needs |
| --- | --- | --- | --- |
| GitHub | state, title, open count, stars | issues into Tasks | the account's saved GitHub token |
| Prices | price, change | no | nothing (Coinbase for crypto, Yahoo for stocks) |
| Signalor | 30 day mentions, sentiment, negatives | no | a key with Brand snapshot read, and a brand ID per row |

Adding a source is one entry in that file.

## Decisions

- Feed values are stored in `cb_feed_values`, not in table cells. A native cell on an imported row blocks deleting its card or person; feed data must not. It also stays out of shared project views.
- Feed columns are read-only. Sorting and filtering work on them.
- GitHub sync is one way, every 10 minutes: one request per repo after the first run (`since`). Pull requests are skipped. A task deleted here stays deleted.
- Synced issues are **not** copied to Google Tasks, since a repo can hold hundreds.
- A board that syncs the same repo does not make a second task for an issue a feed has tracked, and does not bring a deleted one back. The issue-to-task record is kept per account and repo, so it survives removing and re-adding the feed.
- One rows feed per account and repo, enforced by a unique index.
- Tables `cb_feed*` are created on first use; no manual migration. Secrets are sealed with `SECRETS_KEY`.
- Stock quotes use an undocumented Yahoo endpoint and can break without notice.
- A column feed looks up at most 100 distinct keys per run.

## Evidence

`node --test test/feeds.test.mjs` passes. End to end on local PostgreSQL at 390px: live Coinbase and Yahoo answers; GitHub and Signalor answers were faked. Not run against the real GitHub or Signalor APIs.
