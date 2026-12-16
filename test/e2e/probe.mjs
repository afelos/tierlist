// Makes one list in Chrome against the stand-in AI and the real wikis, and prints where each picture came from.
// Usage: node test/e2e/probe.mjs "Dominican foods"   (the prompt must match a scenario in mock-gemini.mjs)
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { preview } from 'vite'
import { startMock } from './mock-gemini.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const prompt = process.argv[2] ?? 'Dominican foods'
const mock = await startMock(8790)
const server = await preview({ configFile: path.join(root, 'lite/vite.config.ts'), preview: { host: '127.0.0.1', port: 5175, strictPort: true }, logLevel: 'warn' })
const APP = 'http://127.0.0.1:5175/'
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'], protocolTimeout: 0 })
try {
  const page = await browser.newPage()
  let refused = 0
  page.on('response', (r) => { if (r.status() === 429) refused++ })
  await page.goto(APP, { waitUntil: 'networkidle0' })
  await page.evaluate(() => {
    localStorage.setItem('gemini-base', 'http://127.0.0.1:8790')
    localStorage.setItem('gemini-key', 'test-key')
    localStorage.setItem('rpm:gemini-4-hydrogen', '1000')
  })
  await page.reload({ waitUntil: 'networkidle0' })
  await page.type('textarea', prompt)
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Make template')).click())
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.startsWith('Looks right')), { timeout: 60000 })
  const started = Date.now()
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Looks right')).click())
  await page.waitForSelector('.board', { timeout: 600000 })
  const items = await page.evaluate(() => new Promise((resolve) => {
    const id = location.hash.split('/')[2]
    indexedDB.open('tierlists').onsuccess = (e) => {
      e.target.result.transaction('lists').objectStore('lists').get(id).onsuccess = (r) => resolve(r.target.result.items)
    }
  }))
  const counts = new Map()
  for (const i of items) if (i.src) counts.set(i.src, (counts.get(i.src) ?? 0) + 1)
  for (const i of items) {
    const file = i.src ? decodeURIComponent(i.src.replace(/\?.*$/, '').split('/').filter((p) => !/^(revision|latest|scale-to-width-down|\d+)$/.test(p)).pop()) : '—'
    console.log(`${i.name.padEnd(28)} ${counts.get(i.src) > 1 ? `[same as ${counts.get(i.src) - 1} other]` : ''.padEnd(0)} ${file}  (${i.src ? new URL(i.src).hostname : ''})`)
  }
  console.log(`\n${items.filter((i) => i.src).length}/${items.length} with a picture, ${[...counts.values()].filter((n) => n > 1).length} pictures shared, ${refused} refusals, ${((Date.now() - started) / 1000).toFixed(0)}s`)
} finally {
  await browser.close()
  await server.close()
  mock.close()
}
