# Super app

Personal life hub: calendar, birthdays, topics to talk about, expenses and trips.
AIs write to it; the app (installable on iPhone) and a calendar feed read from it.

One Cloudflare Worker serves everything, backed by a D1 (SQLite) database:

| Path | What |
| --- | --- |
| `/` | The app (PWA). Add to Home Screen from Safari. |
| `/mcp/<key>` | MCP server for Claude and ChatGPT custom connectors. |
| `/api/add/<type>?key=…&field=…` | Add by link (for AIs that can only open URLs). |
| `/api/help` | Plain-text manual to hand to an AI. |
| `/api/<type>`, `/api/summary` | REST API (Bearer key or `?key=`). |
| `/calendar.ics?key=…` | Subscribe in the iPhone Calendar app. |

Types: `event`, `person`, `topic`, `expense`, `trip`, `trip_item` (see `src/entities.ts`).

## Keys

`KEYS` secret: `me:<random>,instant:<random>,muse:<random>,claude:<random>,chatgpt:<random>`.
Each row records which key wrote it (`source`). Remove one entry to revoke that AI.
Generate keys with `openssl rand -hex 24`.

## First setup (once)

1. Create a free Cloudflare account.
2. `cd super-app && npm install && npx wrangler login`
3. `npx wrangler d1 create superapp` and copy the `database_id`.
4. `npx wrangler secret put KEYS` and paste the keys line.
5. In GitHub repo settings, add Actions secrets: `CLOUDFLARE_API_TOKEN` (template "Edit Cloudflare Workers" + D1 edit),
   `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE_ID`.
6. Merge to `main`: the workflow applies migrations and deploys.

## Add a module

1. New migration in `migrations/` (`000N_name.sql`).
2. New entry in `src/entities.ts`. API, link API, MCP tools and the add form pick it up.
3. A view in `public/index.html` if it needs its own tab.

## Local dev

```
echo 'KEYS=me:test-key-me-0123456789' > .dev.vars
npm run db:local && npm run dev
# open http://127.0.0.1:8787/#key=test-key-me-0123456789
```
