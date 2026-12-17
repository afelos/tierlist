// Browser test of the lite app at phone size, against the stand-in Gemini (mock-gemini.mjs) and the real wikis.
// Run with `npm run lite:e2e` (builds first). Needs Chrome: set CHROME if it isn't at /usr/bin/google-chrome.
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { preview } from 'vite'
import { startMock } from './mock-gemini.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const OUT = process.env.OUT ?? path.join(root, 'test/e2e/shots')
fs.mkdirSync(OUT, { recursive: true })
const MOCK = 'http://127.0.0.1:8790'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const control = (body) => fetch(`${MOCK}/control`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const log = () => fetch(`${MOCK}/log`).then((r) => r.json())
const since = async (t) => (await log()).filter((e) => e.at >= t)

const mock = await startMock(8790)
const server = await preview({ configFile: path.join(root, 'lite/vite.config.ts'), preview: { host: '127.0.0.1', port: 5175, strictPort: true }, logLevel: 'warn' })
const APP = 'http://127.0.0.1:5175/'

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'], protocolTimeout: 0 })
const context = await browser.createBrowserContext()
await context.overridePermissions(new URL(APP).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write'])
const page = await context.newPage()
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message))

const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` })
async function clickText(text, selector = 'button, a, label') {
  const handle = await page.waitForFunction(
    (t, s) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().startsWith(t) && !e.disabled),
    { timeout: 20000 }, text, selector,
  )
  await handle.click()
}
const waitText = (text, timeout = 60000) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text)
const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
/** The open list's items, from the phone's storage: name → { id, src }. */
const listItems = () => page.evaluate(() => new Promise((resolve) => {
  const id = location.hash.split('/')[2]
  indexedDB.open('tierlists').onsuccess = (e) => {
    e.target.result.transaction('lists').objectStore('lists').get(id).onsuccess = (r) =>
      resolve(Object.fromEntries(r.target.result.items.map((i) => [i.name, { id: i.id, src: i.src ?? '', pic: !!i.pic }])))
  }
}))
async function makeList(prompt) {
  await page.goto(APP, { waitUntil: 'networkidle0' })
  await page.type('textarea', prompt)
  await clickText('Make the list')
  await waitText('Did I get this right?')
}
/** Waits for the open list to have all its pictures, which arrive after it opens for ranking. */
async function picturesDone(timeout = 400000) {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const pending = await page.evaluate(() => new Promise((resolve) => {
      const id = location.hash.split('/')[2]
      indexedDB.open('tierlists').onsuccess = (e) => {
        e.target.result.transaction('lists').objectStore('lists').get(id).onsuccess = (r) => resolve(!!r.target.result?.picturesPending)
      }
    }))
    if (!pending && !(await page.$('.banner.working'))) return
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('pictures never finished')
}
/** Waits for a list to open, then for its pictures. */
async function listReady(timeout) {
  await page.waitForSelector('.board', { timeout })
  await picturesDone(timeout)
}
const lastChange = () => page.evaluate(() => [...document.querySelectorAll('dialog .changes')].at(-1)?.textContent)
const lastReply = () => page.evaluate(() => [...document.querySelectorAll('dialog .message.ai')].at(-1)?.textContent)
const fixDone = () => page.waitForFunction(() => !document.querySelector('.working-line'), { timeout: 240000 })
async function askFix(text) {
  await page.type('dialog textarea', text)
  await clickText('Fix it', 'dialog button')
}

try {
  // Key
  await page.goto(APP, { waitUntil: 'networkidle0' })
  await page.evaluate((m) => {
    localStorage.setItem('gemini-base', m)
    localStorage.setItem('rpm:gemini-4-hydrogen', '1000')
    localStorage.setItem('rpm:gemini-3.8-flash', '1000')
    localStorage.setItem('test:quiet-ms', '4000')
  }, MOCK)
  await page.reload({ waitUntil: 'networkidle0' })
  check('home asks for a key first', await page.evaluate(() => document.body.innerText.includes('add a free Gemini key')))
  check('installable: manifest and service worker', await page.evaluate(async () => !!document.querySelector('link[rel=manifest]') && !!(await navigator.serviceWorker?.getRegistration())))
  await page.goto(`${APP}#/settings`)
  await page.type('input[aria-label="Gemini key"]', 'wrong-key')
  await clickText('Save and test')
  await waitText('not accepted')
  check('bad key is reported', true)
  await page.focus('input[aria-label="Gemini key"]')
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyA')
  await page.keyboard.up('Control')
  await page.keyboard.press('Backspace')
  await page.type('input[aria-label="Gemini key"]', 'test-key')
  await clickText('Save and test')
  await waitText('Key works. Using gemini-4-hydrogen')
  check('good key works and picks the best free model', true)

  // Pixar: a cut-off answer is continued, pictures found and checked
  await control({ truncateFirstBuild: true })
  const t0 = Date.now()
  await makeList('All the Pixar movies')
  check('confirm screen shows the plan and its question', await page.evaluate(() => document.body.innerText.includes('Include short films?')))
  check('confirm screen says how many requests it takes', await page.evaluate(() => /about 2 AI requests/.test(document.body.innerText)))
  await clickText('Looks right')
  await page.waitForFunction(() => /Choosing|so far|The AI is answering/.test(document.body.innerText), { timeout: 30000 })
  check('progress shows while the AI writes the list', true, await page.evaluate(() => document.querySelector('.progress h2')?.textContent))
  await page.waitForSelector('.board', { timeout: 240000 })
  check('the list opens to rank before its pictures are all found', !!(await page.$('.banner.working')))
  await picturesDone()
  await control({ truncateFirstBuild: false })
  await shot('01-pixar')
  const pixar = await listItems()
  const pixarCalls = await since(t0)
  check('cut-off answer was continued: all 29 films', Object.keys(pixar).length === 29, String(Object.keys(pixar).length))
  check('most films have a picture saved on the phone', Object.values(pixar).filter((p) => p.pic).length >= 25)
  check('plan, list, rest of the list, picture check', pixarCalls.map((c) => c.kind).join() === 'plan,build,build,check', pixarCalls.map((c) => c.kind).join())
  check('answers are streamed', pixarCalls.every((c) => c.streamed))
  check('picture check got contact sheets', pixarCalls.some((c) => c.kind === 'check' && c.images > 0))
  check('no sideways scroll on the board', await noSideScroll())

  // Ranking one by one
  await clickText('One by one', '.tray button')
  for (const tier of ['A', 'S', 'A']) await clickText(tier, '.tier-buttons button')
  const ranked = await page.evaluate(() => [...document.querySelectorAll('.row')].map((r) => r.querySelectorAll('.tile').length))
  check('one-by-one ranking places items', ranked.reduce((a, b) => a + b, 0) === 3, JSON.stringify(ranked))
  await clickText('Done', '.picked button')
  check('Done leaves one-by-one mode', await page.evaluate(() => !document.querySelector('.picked')))
  await page.reload({ waitUntil: 'networkidle0' })
  await page.waitForSelector('.board')
  check('ranking survives a reload', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.row')].map((r) => r.querySelectorAll('.tile').length))) === JSON.stringify(ranked))

  // Fix it: real changes are counted by the app
  await clickText('Fix it')
  await askFix('Add Hoppers and use four tiers')
  await waitText('Added Hoppers', 60000)
  await fixDone()
  check('fix says what the app actually changed', (await lastChange()) === 'Changed: 1 removed; 1 renamed; 1 added; new tiers.', await lastChange())
  check('fix changed the tiers', (await page.evaluate(() => [...document.querySelectorAll('.tier-label')].map((b) => b.textContent).join())) === 'Masterpiece,Great,Fine,Skip')
  const stats = await page.evaluate(() => document.querySelector('dialog .stats')?.textContent)
  check('fixes are counted apart from making the list', /made in .* with 4 AI requests \(.*\); 1 fix used 1 AI request/.test(stats ?? ''), stats)
  await clickText('Undo last change', 'dialog button')
  await page.waitForFunction(() => document.querySelectorAll('.tier-label').length === 6)
  check('undo restores the tiers', true)
  await page.keyboard.press('Escape')

  // Share link: a friend without a key gets the template with pictures
  await clickText('Share')
  await clickText('Send link', 'dialog button')
  await waitText('Link copied', 10000)
  const link = await page.evaluate(() => navigator.clipboard.readText())
  check('share link fits in a chat message', link.includes('#/s/') && link.length < 8000, `${link.length} chars`)
  await page.keyboard.press('Escape')
  const friendContext = await browser.createBrowserContext()
  const friend = await friendContext.newPage()
  await friend.goto(link.replace(/^https?:\/\/[^/]+\/(tierlist\/)?/, APP), { waitUntil: 'networkidle0' })
  const save = await friend.waitForFunction(() => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Save and start ranking')), { timeout: 20000 })
  await save.click()
  await friend.waitForSelector('.board', { timeout: 120000 })
  await friend.waitForFunction(() => document.querySelectorAll('.tile img[src^="blob:"]').length >= 20, { timeout: 120000 }).catch(() => undefined)
  const friendView = await friend.evaluate(() => ({ tiles: document.querySelectorAll('.tile').length, blobs: document.querySelectorAll('.tile img[src^="blob:"]').length }))
  check('friend gets the template with pictures, without a key', friendView.tiles === 29 && friendView.blobs >= 20, JSON.stringify(friendView))
  await friendContext.close()

  // Copy without the AI, then a second list reuses the saved pictures
  const before = (await log()).length
  await page.goto(APP, { waitUntil: 'networkidle0' })
  await page.evaluate(() => document.querySelector('.card').click())
  await page.waitForSelector('.board')
  await clickText('Fix it')
  await clickText('Make a copy', 'dialog button')
  await page.waitForFunction(() => document.querySelector('.title')?.textContent.includes('(copy)'))
  check('copy makes a new list with no AI request', (await log()).length === before)
  let downloads = 0
  const countDownloads = (r) => { if (r.url().startsWith('https://upload.wikimedia.org/')) downloads++ }
  page.on('request', countDownloads)
  await makeList('All the Pixar movies again')
  await clickText('Looks right')
  await listReady(240000)
  page.off('request', countDownloads)
  check('second list reuses saved pictures without downloading', downloads === 0, `${downloads} downloads`)

  // One Piece: pictures from the fan wiki by name, staying under the per-minute limit
  await page.evaluate(() => localStorage.setItem('rpm:gemini-4-hydrogen', '2'))
  const t2 = Date.now()
  await makeList('Every One Piece devil fruit')
  await clickText('Looks right')
  await page.waitForFunction(() => /free plan allows 2 AI requests a minute/.test(document.body.innerText), { timeout: 60000 })
  check('waits to stay under the per-minute limit', true)
  await listReady(240000)
  await page.evaluate(() => localStorage.setItem('rpm:gemini-4-hydrogen', '1000'))
  const fruits = Object.values(await listItems())
  check('One Piece fruits get pictures from the fan wiki by name', fruits.length === 18 && fruits.filter((f) => f.src).length >= 15, `${fruits.filter((f) => f.src).length}/${fruits.length}`)
  check('whole list in one request: plan, list, picture check', (await since(t2)).map((c) => c.kind).join() === 'plan,build,check')

  // Pokémon: each form gets its own official artwork
  await makeList('Starter Pokémon and their alternate forms')
  await clickText('Looks right')
  await listReady(240000)
  await shot('02-pokemon')
  const poke = await listItems()
  const file = (n) => poke[n]?.src.split('/').pop()
  const art = { Charizard: '6.png', 'Mega Charizard X': '10034.png', 'Mega Charizard Y': '10035.png', 'Gigantamax Charizard': '10196.png', 'Mega Venusaur': '10033.png', 'Alolan Raichu': '10100.png' }
  const wrongArt = Object.entries(art).filter(([n, f]) => file(n) !== f)
  check('every form gets its own official artwork', !wrongArt.length, wrongArt.map(([n]) => `${n}: ${file(n)}`).join(', '))

  // Fix chat: honest about what changed, and about Google's failures
  await clickText('Fix it')
  await askFix('The Mega forms have the wrong pictures')
  await page.waitForSelector('dialog .working-line', { timeout: 10000 })
  check('fix shows a live step while it works', true)
  await fixDone()
  check('picture fix says how many new pictures it found', /^Changed: \d+ new pictures?/.test((await lastChange()) ?? ''), await lastChange())
  const after = await listItems()
  check('the backup wiki gives each Mega its own file', /Mega_X/.test(after['Mega Charizard X'].src) && /Mega_Y/.test(after['Mega Charizard Y'].src), `${after['Mega Charizard X'].src.slice(-60)}`)
  await askFix('Are you working on it?')
  await waitText("Yes, I'm still working on it.", 60000)
  await fixDone()
  check('a reply that changes nothing says so', (await lastChange()) === 'Nothing was changed.', await lastChange())
  // Google's server errors. Steps can flash by, so every one shown in the chat is recorded.
  await page.evaluate(() => {
    localStorage.setItem('test:wait-scale', '0.1')
    window.fixSteps = []
    new MutationObserver(() => {
      const step = document.querySelector('dialog .working-line')?.textContent
      if (step && window.fixSteps.at(-1) !== step) window.fixSteps.push(step)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const fixSteps = () => page.evaluate(() => window.fixSteps.join(' / '))
  const clearBusy = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('busy:')).forEach((k) => localStorage.removeItem(k)))

  await control({ serverErrors: 1, serverErrorStatus: 503 })
  let t5 = Date.now()
  await askFix('Are you working on it?')
  await fixDone()
  check('high demand on one model switches to another at once', /gemini-4-hydrogen is overloaded\. Trying another free model \(gemini-3\.8-flash\)/.test(await fixSteps()), await fixSteps())
  check('and the fix goes through', ((await lastReply()) ?? '').includes("I'm still working on it") && (await since(t5)).map((c) => c.model).join() === 'gemini-4-hydrogen,gemini-3.8-flash')
  t5 = Date.now()
  await askFix('Are you working on it?')
  await fixDone()
  check('an overloaded model is tried last for a while', (await since(t5)).map((c) => c.model).join() === 'gemini-3.8-flash')
  await clearBusy()

  await control({ serverErrors: 1, serverErrorStatus: 500 })
  await askFix('Are you working on it?')
  await fixDone()
  check('another server error shows what Google said and is retried', /Google's AI had a problem \(500: An internal error has occurred\.\)\. Trying again in 5s, 1 of 2/.test(await fixSteps()))
  check('and that fix goes through too', ((await lastReply()) ?? '').includes("I'm still working on it"))

  await control({ serverErrors: 99, serverErrorStatus: 503 })
  await askFix('Are you working on it?')
  await fixDone()
  check('with every model overloaded, the last one waits longer', /high demand .*Trying again in 30s, 2 of 3/.test(await fixSteps()))
  check('and the chat says so, and that nothing changed', /in high demand right now \(503: This model is currently experiencing high demand\.\)\. Nothing is lost.*Nothing was changed\./.test((await lastReply()) ?? ''), await lastReply())
  await clearBusy()
  await control({ serverErrors: 0 })
  await page.keyboard.press('Escape')

  // A stuck page reader: the app notices the silence and tries again without reading pages
  const t4 = Date.now()
  await control({ stallWithPages: 1 })
  await makeList('Call of Duty Zombies maps')
  // Steps can flash by, so every one shown is recorded.
  await page.evaluate(() => {
    window.steps = []
    new MutationObserver(() => {
      const step = document.querySelector('.progress h2')?.textContent
      if (step && window.steps.at(-1) !== step) window.steps.push(step)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await clickText('Looks right')
  await listReady(240000)
  const steps = await page.evaluate(() => window.steps)
  check('a silent request is noticed and retried without reading pages', steps.some((t) => /went quiet\. Trying again without reading web pages/.test(t)), steps.join(' / '))
  const builds = (await since(t4)).filter((c) => c.kind === 'build')
  check('the retry worked without reading pages', builds.length === 2 && builds[0].tools && !builds[1].tools, JSON.stringify(builds.map((b) => b.tools)))

  // Indie games: a row asked for in the prompt, and pictures for nearly all without tripping Wikipedia's limit
  let refused = 0
  const countRefusals = (r) => { if (/wikipedia\.org|wikimedia\.org/.test(r.url()) && r.status() === 429) refused++ }
  page.on('response', countRefusals)
  await makeList("The best indie games of all time, with an extra row for games I haven't played")
  const tierPreview = () => page.evaluate(() => [...document.querySelectorAll('.tier-preview span')].map((s) => s.textContent).join())
  check('confirm screen shows the tiers asked for', (await tierPreview()) === "S,A,B,C,D,F,Haven't played")
  await clickText('Glitz Pit', 'button.chip')
  check('another tier style keeps the extra row', (await tierPreview()) === "Champion,Main Event,Major League,Minor League,Rookie,Booed Off,Haven't played")
  await clickText('Classic', 'button.chip')
  const t3 = Date.now()
  await clickText('Looks right')
  await listReady(400000)
  page.off('response', countRefusals)
  await shot('03-indie')
  const games = Object.entries(await listItems())
  const without = games.filter(([, g]) => !g.src).map(([n]) => n)
  console.log(`  indie: ${games.length - without.length}/${games.length} pictures in ${((Date.now() - t3) / 1000).toFixed(0)}s, ${refused} Wikipedia refusals. Without: ${without.join(' | ')}`)
  check('a row asked for in the prompt is there from the start', (await page.evaluate(() => [...document.querySelectorAll('.tier-label')].at(-1)?.textContent)) === "Haven't played")
  check('nearly every indie game has a picture', without.length <= 3, `${games.length - without.length}/${games.length}`)

  // Dominican food: obscure for English Wikipedia. The local Wikipedia and Commons fill gaps, without namesakes or repeats.
  await makeList('50 Dominican foods')
  const t6 = Date.now()
  await clickText('Looks right')
  await listReady(400000)
  const dishes = Object.entries(await listItems())
  const srcs = dishes.map(([, d]) => d.src).filter(Boolean)
  console.log(`  dominican: ${srcs.length}/${dishes.length} pictures in ${((Date.now() - t6) / 1000).toFixed(0)}s`)
  check('most Dominican dishes get a picture', srcs.length >= 28, `${srcs.length}/${dishes.length}`)
  check('no picture is used for two dishes', new Set(srcs).size === srcs.length)
  check('no namesakes: Chenchén is not an athlete, Jalao not a palace', !/Guan_Chenchen|Khana/.test(srcs.join(' ')))

  // Paper Mario enemies: the app reads Mario Wiki's bestiary itself and hands the AI every name on it as a checklist.
  // "A lot is missing" makes the fix go through the groups again, even after the AI gets lost reading pages.
  const t7 = Date.now()
  await makeList('Every enemy in Paper Mario')
  await clickText('Looks right')
  await listReady(400000)
  const firstBuild = (await since(t7)).find((c) => c.kind === 'build')
  check('the catalog is read by the app and the AI chooses from it', firstBuild?.candidates > 100 && !firstBuild.tools, `${firstBuild?.candidates} names, page reading ${firstBuild?.tools}`)
  const firstCount = Object.keys(await listItems()).length
  await control({ tooManyToolCalls: 1 })
  const t8 = Date.now()
  await clickText('Fix it')
  await askFix('This is missing a lot of enemies. Maybe look at existing databases for catalogs')
  await fixDone()
  const fixCalls = await since(t8)
  check('a fix stuck reading pages is asked again without them', fixCalls.filter((c) => c.kind === 'fix').map((c) => c.tools).join() === 'true,false')
  check('"a lot is missing" lists the groups again', fixCalls.some((c) => c.kind === 'build'))
  const secondCount = Object.keys(await listItems()).length
  check('missing items were added', secondCount > firstCount && /missing items? added/.test(await lastChange()), `${firstCount} → ${secondCount}: ${await lastChange()}`)
  await page.keyboard.press('Escape')

  // Daily limit on the best model: the next one takes over. A refused option is remembered.
  await control({ exhausted: ['gemini-4-hydrogen'], perMinuteOnce: true, rejectSchemaWithTools: true })
  const t1 = Date.now()
  await makeList('Pixar movies, third time')
  const planCalls = await since(t1)
  check('per-minute limit waits and retries', planCalls.filter((c) => c.kind === 'plan').length >= 2)
  check('daily limit switches to the next free model', planCalls.at(-1).model === 'gemini-3.8-flash', planCalls.map((c) => c.model).join(','))
  await clickText('Looks right')
  await listReady(240000)
  check('fell back to JSON in the prompt', (await since(t1)).some((c) => c.kind === 'build' && c.tools && !c.schema))
  check('remembers the refused option', await page.evaluate(() => JSON.parse(localStorage.getItem('quirks:gemini-3.8-flash') ?? '{}').noSchemaWithTools === true))

  // All free models used up
  await control({ exhausted: ['gemini-4-hydrogen', 'gemini-3.8-flash'], zero: ['gemini-3.6-flash'], rejectSchemaWithTools: false })
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('exhausted:')).forEach((k) => localStorage.removeItem(k)))
  await makeList('Taylor Swift albums').catch(() => undefined)
  await waitText('free AI limit for today is used up', 30000)
  check('used-up daily limit is explained with the reset time', await page.evaluate(() => /resets at \d{1,2}:\d{2}/i.test(document.body.innerText)))
  const learned = await page.evaluate(() => ({ limit: localStorage.getItem('limit:gemini-4-hydrogen'), nofree: localStorage.getItem('nofree:gemini-3.6-flash') }))
  check('learns daily limits and skips models with no free requests', learned.limit === '20' && learned.nofree === '1', JSON.stringify(learned))
  const callsBefore = (await log()).length
  await makeList('Taylor Swift albums, again').catch(() => undefined)
  await waitText('free AI limit for today is used up', 30000)
  check('used-up and no-free models are not asked again the same day', (await log()).length === callsBefore)
  check('no sideways scroll anywhere checked', await noSideScroll())
} catch (error) {
  check('test ran to the end', false, error.stack)
  await shot('error').catch(() => undefined)
} finally {
  await browser.close()
  await server.close()
  mock.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
}
