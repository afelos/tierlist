// Draws the lite app's icons (lite/public/icon-*.png): the Glitz Pit sign on a sky, in Chrome so the font matches.
// node scripts/lite-icons.mjs   (needs Chrome; set CHROME if it isn't at /usr/bin/google-chrome)
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const root = path.resolve(import.meta.dirname, '..')
const font = fs.readFileSync(path.join(root, 'node_modules/@fontsource/lilita-one/files/lilita-one-latin-400-normal.woff2')).toString('base64')
const star = 'M50,5 L62,36 L96,37 L69,58 L79,92 L50,72 L21,92 L31,58 L4,37 L38,36 Z'
const html = `<!doctype html><style>
@font-face { font-family: Lilita; src: url(data:font/woff2;base64,${font}); }
html, body { margin: 0; }
.icon { width: 512px; height: 512px; display: grid; place-items: center; background: linear-gradient(#8ed1fc, #d7f0ff); }
.sign { width: 340px; height: 300px; display: grid; place-items: center; align-content: center; gap: 4px; position: relative;
  background: #ef4f4f; border: 6px solid #2a1f3d; border-radius: 44px; transform: rotate(-4deg);
  box-shadow: 0 0 0 8px #fff, 0 0 0 14px #2a1f3d, 12px 16px 0 14px rgb(42 31 61 / .25); }
.sign::before { content: ''; position: absolute; inset: 12px; border-radius: 32px;
  background: radial-gradient(circle, #fff6b0 0 6px, transparent 7px) 0 0 / 34px 34px repeat-x,
              radial-gradient(circle, #fff6b0 0 6px, transparent 7px) 0 100% / 34px 34px repeat-x; }
svg { width: 150px; height: 150px; }
.name { font: 76px/1 Lilita; color: #ffcf3f; -webkit-text-stroke: 5px #2a1f3d; paint-order: stroke fill; text-shadow: 0 7px 0 #2a1f3d; white-space: nowrap; }
</style><div class="icon"><div class="sign">
<svg viewBox="0 0 100 100"><path d="${star}" fill="#ffcf3f" stroke="#2a1f3d" stroke-width="6" stroke-linejoin="round"/>
<circle cx="40" cy="50" r="4.5" fill="#2a1f3d"/><circle cx="60" cy="50" r="4.5" fill="#2a1f3d"/></svg>
<div class="name">Glitz Pit</div></div></div>`

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage()
for (const size of [192, 512]) {
  await page.setViewport({ width: 512, height: 512, deviceScaleFactor: size / 512 })
  await page.setContent(html, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: path.join(root, `lite/public/icon-${size}.png`), clip: { x: 0, y: 0, width: 512, height: 512 } })
}
await browser.close()
