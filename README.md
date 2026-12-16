# Glitz Pit

A tier list maker. Describe what you want to rank, confirm what the AI understood, and it lists the items and finds their pictures. Rank
them in slides, fix the template by telling it what's wrong, and share it by link.

**The version in use is the free phone app in [`lite/`](lite/README.md), live at https://afelos.github.io/tierlist/.**
It runs entirely in the browser on Gemini's free tier: each person adds their own free Gemini key in Settings, which
stays in that browser and is only sent to Google. There is no server, no account and no cost. See
[lite/README.md](lite/README.md) for setup, limits and tests.

## Older server version (not in use)

The rest of this page is about the first version (`server/`, `src/`): a Node server on the Claude API for invited
friends. It was never put online and needs an Anthropic API key that this project doesn't have. It's kept for reference.

### Run it

Needs Node 22.18 or newer.

```sh
npm install
cp .env.example .env      # add ANTHROPIC_API_KEY
npm run build
npm run invite -- "Your name" --admin
npm start
```

Open the link that `invite` printed. More friends can be invited from **Friends** in the app.

For development, run `npm run dev:server` and `npm run dev:web`. `npm test` runs the tests.

### The API key

A Claude subscription login must not be used to serve other people. Max, Ultra and Team plans include monthly API
credits instead:

1. In claude.ai, go to Settings > Billing > API credits and link a Console organization. The link can't be changed
   later without contacting support.
2. In that Console organization, create a workspace for this app with a spend limit, then create a key in it.
3. Put the key in `.env`. It stays on the server.
4. Leave auto-reload off if you never want to pay beyond the included credits.

The app has its own limits too: `MONTHLY_LIMIT` for everyone, `FRIEND_MONTHLY_LIMIT` per friend (editable in the app)
and `JOB_LIMIT` per generation or fix. They are estimates from token usage and can overshoot by one request, so the
Console limit is the hard one.

### Putting it online

It is one Node process plus a data folder, so it needs a host with a persistent disk (not serverless) and HTTPS.

```sh
docker build -t tierlist .
docker run -d --env-file .env -e HOST=0.0.0.0 -p 8787:8787 -v tierlist-data:/app/data tierlist
docker exec <container> node server/invite.ts "Your name" --admin
```

Set `PUBLIC_URL` to the HTTPS address. Back up the data folder: it has the database and the pictures.

### How it works

| File | What it does |
| --- | --- |
| `server/jobs.ts` | The pipeline: plan, confirm, research, pictures, vision check, repair. Also budgets. |
| `server/tools.ts` | What the AI can do: read pages, import rows, edit items, set pictures and layout. |
| `server/page.ts` | Turns HTML into numbered tables and lists for exact imports. |
| `server/items.ts` | Merging the same thing across groups, and splitting variants. |
| `server/net.ts` | Fetching: no private addresses, honours robots.txt and crawl delays. |
| `server/prompts.ts` | All prompts. |
| `server/ai.ts` | The Claude API adapter. |
| `src/` | The PWA. |

### Limits to know about

- Sites that block bots are skipped, never bypassed.
- Pictures belong to their owners. Keep this private; a public version needs credits and a takedown process.
- Pages that need JavaScript to show their content can't be read.
- 500 items per list.
