# Glitz Pit (lite)

The free version: a web app that runs entirely on the phone. No server, no hosting bill, no AI bill.

- **AI:** Google Gemini's free plan, called straight from the phone with a key saved on that phone.
- **Storage:** lists, rankings and pictures are saved on the phone (IndexedDB). Nothing is uploaded anywhere.
- **Hosting:** any free static host. It's just files.
- **Sharing:** a template goes as a link (or a small file when it's big). The person opening it needs no key.

## Put it online (GitHub Pages, free)

1. Make a GitHub account and a new **public** repository (Pages is free for public repos). The code has no keys or
   personal data in it.
2. Push this project to it:
   ```sh
   git init -b main
   git add .
   git commit -m "Tier lists"
   git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
   git push -u origin main
   ```
3. In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. The "Publish lite app" workflow runs on each push. When it's green, the app is at
   `https://YOUR-NAME.github.io/YOUR-REPO/`.

Without git: run `npm run lite:build` and upload the contents of `lite/dist/` to any static host (Netlify Drop,
Cloudflare Pages, a repo's `docs/` folder…).

## Set up the phone

1. Open the address on the phone. Android Chrome: menu → **Add to Home screen** (or **Install app**). iPhone Safari:
   Share → **Add to Home Screen**.
2. Get a Gemini key: sign in at <https://aistudio.google.com/apikey> with the Google account made for this, and
   **Create API key**. Don't turn on billing for that account; then the key can never cost money.
3. In the app: **Settings** → paste the key → **Save and test**. Add a name, which is shown on shared rankings.

## Limits worth knowing

- A list usually takes 3 AI requests: understanding the request, listing the items (one more per 250 items), and
  checking the pictures. "Fix it" is one request. When a model's daily limit runs out, the app moves to the next
  free model; when all are out, it says so. Limits reset at midnight Pacific time.
- How a list is made: **collect, then choose.** The AI's first request names the catalogs for each group (a bestiary,
  a "List of" page, a wiki category). The app reads them itself, with no AI request, and keeps every name linked in
  their tables and lists with its link and the picture beside it. The AI then gets those names numbered and answers
  with the numbers that belong, plus anything the catalogs miss from what it knows. Its answer is short, so it comes
  in seconds rather than minutes, and how complete a list is depends on the catalogs rather than on the AI's memory.
  Pages the app can't read (sites that don't allow browsers) are left for Google's page reader instead.
- Gemini's free plan has no Google Search, so a topic without a readable catalog still depends on what the AI knows.
- The list opens for ranking as soon as the items are chosen. Pictures are found, saved and checked while it's in
  use, and written back only where the picture wasn't changed by hand meanwhile. Opening it again later carries on.
- Each list records how long each stage took (shown in "Fix it").
- Free-plan requests may be used by Google to improve its products. Don't type anything private.
- Keep the app open while a list is being made. If it's closed part way, it continues from where it stopped.
- Pictures don't use AI requests. They come from the item's own wiki page, a search of the topic's fan wikis by name,
  and Wikipedia: the item's article, then "Name (video game)"-style titles 50 at a time, then a search by name. When
  an article's top picture is a wide logo, Wikipedia doesn't offer it as the article's picture, so the app reads the
  top of the article for it. Then the Wikipedia in the topic's own language (Spanish for Dominican food), then
  Wikimedia Commons photos whose file name has the item's name and whose category shares a word with the topic.
  One picture is never kept for several different items. Pictures already saved for another list are reused.
- Which Gemini model is used makes no difference to pictures: finding them uses no AI, only the final check does.
- `node test/e2e/probe.mjs "prompt"` makes one list in Chrome against the stand-in AI and prints where each picture
  came from, to look into picture problems (the prompt must match a scenario in `test/e2e/mock-gemini.mjs`).
- Wikimedia allows a browser about 200 API requests a minute, 3 at a time. The app spaces its Wikipedia requests and
  waits out "too many requests" answers as the site asks, instead of treating them as "no picture".
- Answers are streamed, so the screen shows the choice being made ("Choosing the items: 42 so far"). The app only
  gives up on a request when Google sends nothing for 2½ minutes before the answer starts, or 90 seconds during it.
  Then it tries again without reading web pages (Google's page reader can get stuck on a site), then on the next model.
- Google's page reader takes in only part of a big page (Mario Wiki's bestiaries are about 1 MB each), which is why
  the app reads catalogs itself. `node test/e2e/catalog-probe.mjs URL…` shows what it collects from a page.
- Telling "Fix it" that a lot is missing makes the app go through every group again against those pages (and any
  catalog links in the message) and add what the list lacks. If the AI gets lost reading pages (TOO_MANY_TOOL_CALLS), it's asked again without page reading.
- A list holds at most 400 items; the summary says so when a list reaches that.
- Extra tier rows asked for in the request ("a row for games I haven't played") are set up from the start.
- Tier names come in styles, picked on the confirm screen or later under "Tiers": Classic S to F, Glitz Pit,
  Cradle, Hades boons, Fantasy Life, Stormlight (`tierStyles.ts`), plus one the AI themes on the topic when it plans
  the list (its own ranks when the topic has them, like Hollow Knight's Radiant / Ascended / Attuned). The last style
  picked is offered first next time. Renaming under "Tiers" keeps what's ranked in each row.
- Forms and versions ("Mega Charizard X", "Alolan Raichu") usually lead to their subject's wiki page; the app then
  looks for the form's own file on that page instead of using the page's main picture. Pokémon lists get official
  artwork from PokeAPI first (`pokemon.ts`), since Bulbapedia turns browsers' requests away.
- "Fix it" applies the AI's answer at once, then shows what the app actually changed ("Changed: 2 new pictures" or
  "Nothing was changed"), so a reply can't claim work that isn't happening.
- Settings shows the AI requests and tokens used today per model. Google doesn't publish the free daily limits; the
  app learns each model's limit the first time it runs out. Each list records how long it took and what it used.
- Pictures come from Wikipedia and fan wikis that let apps read them. Sites that don't still show their pictures,
  but those can't be saved for offline use or drawn into ranking images.

## Code

`lite/src`: `gemini.ts` (API calls, free-model fallback, limits), `build.ts` (plan → items → pictures → check, fix,
undo), `prompts.ts`, `pictures.ts` (finding, saving and checking pictures), `wiki.ts` (Wikipedia and MediaWiki APIs,
page previews, list pages), `share.ts` (links and files), `store.ts` (IndexedDB and settings). The board, slides and
ranking images are shared with the full app (`src/BoardView.tsx`, `src/exportImages.ts`, `shared/`).

The look is papercraft (`paper.css`, `Fun.tsx` for the sign, the flipping star and the confetti), with the fonts
Lilita One and Nunito bundled from `@fontsource`, so it works offline and asks no font server. The icons are drawn
from the same sign by `node scripts/lite-icons.mjs`.

Develop with `npm run lite:dev`; build with `npm run lite:build`.

## Tests

`npm test` runs the unit tests. `npm run lite:e2e` builds the app and drives it in Chrome at phone size against a
stand-in Gemini (`test/e2e/mock-gemini.mjs`) and the real wikis: making lists, pictures, ranking, fixing, sharing,
Google's errors and limits. Set `CHROME` if Chrome isn't at `/usr/bin/google-chrome`. Screenshots go to `test/e2e/shots/`.
`node test/e2e/screens.mjs [wide]` (after a build) only takes screenshots of each screen, for checking the look.

`GEMINI_KEY=… npm run lite:bench` measures the real thing: six prompts with things each list must have (Pixar films,
Paper Mario enemies, starter Pokémon, Dominican food, Hollow Knight bosses, Taylor Swift albums), scoring how complete
each list is, how soon it opens, how long each stage takes, requests, tokens and pictures. It uses about 3 AI requests
per prompt; `npm run lite:bench -- pixar` runs one. The key is only given to the test browser. The report goes to
`test/e2e/shots/bench-<date>.md`.
