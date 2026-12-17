// Measures how well the app makes lists with the real Gemini: how complete each list is (against things it must
// have), how long each stage takes, how many AI requests it uses and how many items get a picture.
//
//   GEMINI_KEY=your-key npm run lite:bench           (all prompts, about 3 AI requests each)
//   GEMINI_KEY=your-key npm run lite:bench -- pixar  (only prompts whose name contains "pixar")
//   MOCK=1 npm run lite:bench                        (against the stand-in AI, to check the script itself)
//
// The key is only handed to the app in the test browser; it isn't printed or saved. The report goes to
// test/e2e/shots/bench-<date>.md. Needs Chrome: set CHROME if it isn't at /usr/bin/google-chrome.
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { preview } from 'vite'
import { startMock } from './mock-gemini.mjs'

/** Each prompt with things any complete list must have. Kept to well-known, stable facts. */
const CASES = [
  { name: 'pixar', prompt: 'All the Pixar movies', must: ['Toy Story', 'Up', 'Coco', 'Ratatouille', 'WALL-E', 'Inside Out 2', 'Luca', 'Elio', 'Turning Red', 'Lightyear'] },
  {
    name: 'paper-mario', prompt: 'Every enemy in the original Paper Mario (N64)',
    must: ['Goomba', 'Spiked Goomba', 'Paragoomba', 'Koopa Troopa', 'Fuzzy', 'Bob-omb', 'Bullet Bill', 'Dry Bones', 'Pokey', 'Duplighost', 'Lakitu', 'Spiny', 'Magikoopa', 'Shy Guy', 'Clubba'],
  },
  {
    name: 'pokemon', prompt: 'Every starter Pokémon and its evolutions, with Mega forms',
    must: ['Bulbasaur', 'Venusaur', 'Mega Venusaur', 'Charizard', 'Mega Charizard X', 'Mega Charizard Y', 'Blastoise', 'Greninja', 'Sprigatito', 'Meowscarada', 'Incineroar'],
  },
  { name: 'dominican', prompt: '50 Dominican foods', must: ['Mangú', 'Sancocho', 'Habichuelas con dulce', 'Chicharrón', 'Tostones', 'Pastelón', 'Mofongo', 'Locrio'] },
  {
    name: 'hollow-knight', prompt: 'Every boss in Hollow Knight',
    must: ['False Knight', 'Hornet', 'Mantis Lords', 'Soul Master', 'The Radiance', 'Nightmare King Grimm', 'Pure Vessel', 'Broken Vessel', 'Dung Defender', 'Uumuu'],
  },
  {
    name: 'taylor-swift', prompt: 'Every Taylor Swift studio album',
    must: ['Taylor Swift', 'Fearless', 'Speak Now', 'Red', '1989', 'Reputation', 'Lover', 'Folklore', 'Evermore', 'Midnights', 'The Tortured Poets Department'],
  },
]

const root = path.resolve(import.meta.dirname, '../..')
const mock = process.env.MOCK === '1'
const key = mock ? 'test-key' : process.env.GEMINI_KEY
if (!key) {
  console.error('Set GEMINI_KEY to your Gemini key (or MOCK=1 to try the script against the stand-in AI).')
  process.exit(1)
}
const only = process.argv[2]
const cases = CASES.filter((c) => !only || c.name.includes(only))

const fake = mock ? await startMock(8790) : undefined
const server = await preview({ configFile: path.join(root, 'lite/vite.config.ts'), preview: { host: '127.0.0.1', port: 5177, strictPort: true }, logLevel: 'warn' })
const APP = 'http://127.0.0.1:5177/'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
await page.goto(APP, { waitUntil: 'networkidle0' })
await page.evaluate((key, mock) => {
  localStorage.setItem('gemini-key', key)
  if (mock) localStorage.setItem('gemini-base', 'http://127.0.0.1:8790')
}, key, mock)

const simple = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')
const clickText = async (text) => (await page.waitForFunction(
  (t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(t) && !b.disabled), { timeout: 600000 }, text,
)).click()
const current = () => page.evaluate(() => new Promise((resolve) => {
  const id = location.hash.split('/')[2]
  indexedDB.open('tierlists').onsuccess = (e) => {
    e.target.result.transaction('lists').objectStore('lists').get(id).onsuccess = (r) => resolve(r.target.result)
  }
}))

const rows = []
for (const c of cases) {
  console.log(`\n${c.name}: ${c.prompt}`)
  const started = Date.now()
  let row = { name: c.name, prompt: c.prompt }
  try {
    await page.goto(APP, { waitUntil: 'networkidle0' })
    await page.type('textarea', c.prompt)
    await clickText('Make the list')
    await page.waitForFunction(() => /Did I get this right|didn't finish/.test(document.body.innerText), { timeout: 600000 })
    await clickText('Looks right')
    await page.waitForSelector('.board', { timeout: 900000 })
    const opened = Date.now() - started
    for (;;) {
      const list = await current()
      if (!list.picturesPending && !(await page.$('.banner.working'))) break
      await new Promise((r) => setTimeout(r, 1000))
    }
    const list = await current()
    const names = list.items.map((i) => simple(i.name))
    const found = c.must.filter((m) => names.some((n) => n === simple(m) || n.includes(simple(m))))
    const s = list.stats ?? {}
    row = {
      ...row, items: list.items.length, recall: `${found.length}/${c.must.length}`,
      missing: c.must.filter((m) => !found.includes(m)).join(', '),
      pictures: `${list.items.filter((i) => i.src || i.pic).length}/${list.items.length}`,
      openedAfter: Math.round(opened / 1000), total: Math.round((Date.now() - started) / 1000),
      phases: Object.entries(s.phases ?? {}).map(([p, v]) => `${p} ${v}s`).join(', '),
      requests: s.requests, tokens: s.tokens,
    }
  } catch (error) {
    row.error = error.message.split('\n')[0]
  }
  console.log(row)
  rows.push(row)
}

await browser.close()
await server.close()
fake?.close()

const day = new Date().toISOString().slice(0, 10)
const lines = [
  `# Benchmark ${day}${mock ? ' (stand-in AI)' : ''}`, '',
  '| List | Items | Must-haves | Pictures | Open to rank | Done | Stages | Requests | Tokens | Missing |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => r.error
    ? `| ${r.name} | error: ${r.error} | | | | | | | | |`
    : `| ${r.name} | ${r.items} | ${r.recall} | ${r.pictures} | ${r.openedAfter} s | ${r.total} s | ${r.phases} | ${r.requests} | ${r.tokens} | ${r.missing} |`),
]
const out = path.join(root, 'test/e2e/shots', `bench-${day}${mock ? '-mock' : ''}.md`)
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, `${lines.join('\n')}\n`)
console.log(`\n${lines.join('\n')}\n\nSaved to ${out}`)
