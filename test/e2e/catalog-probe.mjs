// Shows what the app collects from catalog pages, in Chrome through the app's own code:
// node test/e2e/catalog-probe.mjs URL...  (starts the dev server itself)
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import { createServer } from 'vite'

const root = path.resolve(import.meta.dirname, '../..')
const server = await createServer({ configFile: path.join(root, 'lite/vite.config.ts'), server: { port: 5176, strictPort: true }, logLevel: 'warn' })
await server.listen()
const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage()
await page.goto('http://localhost:5176/', { waitUntil: 'networkidle0' })
for (const url of process.argv.slice(2)) {
  const started = Date.now()
  const found = await page.evaluate(async (url) => (await import('/src/wiki.ts')).catalog(url), url)
  const pictures = found.filter((c) => c.src).length
  console.log(`\n${url}\n  ${found.length} names, ${pictures} with a picture, ${((Date.now() - started) / 1000).toFixed(1)} s`)
  console.log(`  ${found.slice(0, 40).map((c) => c.name).join(' | ')}`)
}
await browser.close()
await server.close()
