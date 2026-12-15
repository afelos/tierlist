import './setup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_TIERS, type Template } from '../shared/types.ts'
import { arrange, move } from '../shared/board.ts'
import { makeSlides } from '../shared/slides.ts'

const { importBlock, split, upsert } = await import('../server/items.ts')
const { parsePage } = await import('../server/page.ts')
const { checkUrl, get, isPublicAddress } = await import('../server/net.ts')
const { isRaster } = await import('../server/images.ts')
const { layout } = await import('../src/exportImages.ts')

const blank = (): Template => ({
  id: 't', ownerId: 'u', ownerName: 'U', prompt: '', title: '', status: 'ready', groups: [], items: [],
  tiers: DEFAULT_TIERS, slideSize: 24, messages: [], nextItem: 1, createdAt: 0, updatedAt: 0,
})
const wiki = (p: string) => `https://wiki.example/${p}`

test('another name for the same article merges across groups', () => {
  const t = blank()
  upsert(t, { name: 'Micro-Goomba', group: '64', link: wiki('Mini_Goomba') })
  assert.equal(upsert(t, { name: 'Mini Goomba', group: 'Galaxy', link: wiki('Mini_Goomba') }).outcome, 'merged')
  assert.equal(t.items.length, 1)
  assert.deepEqual(t.items[0]!.groups, ['64', 'Galaxy'])
})

test('a qualified name on the base article is a separate variant', () => {
  const t = blank()
  upsert(t, { name: 'Goomba', group: '64', link: wiki('Goomba') })
  upsert(t, { name: 'Cat Goomba', group: 'Fury', link: wiki('Goomba') })
  upsert(t, { name: 'Cat Goomba', group: '3D World', link: wiki('Cat_Goomba') })
  assert.deepEqual(t.items.map((i) => i.name), ['Goomba', 'Cat Goomba'])
})

test('two names on one article in the same group stay apart', () => {
  const t = blank()
  upsert(t, { name: 'Electrogoomba', group: 'G', link: wiki('Octoomba') })
  upsert(t, { name: 'Octopus', group: 'G', link: wiki('Octoomba') })
  assert.equal(t.items.length, 2)
})

test('the same name with different articles stays apart', () => {
  const t = blank()
  upsert(t, { name: 'Halloween', link: wiki('Halloween_(1978_film)') })
  upsert(t, { name: 'Halloween', link: wiki('Halloween_(2018_film)') })
  assert.equal(t.items.length, 2)
})

test('split gives the alias its own picture back', () => {
  const t = blank()
  upsert(t, { name: 'Unagi', group: '64', link: wiki('Maw-Ray'), src: wiki('u.png') })
  upsert(t, { name: 'Maw-Ray', group: 'Odyssey', link: wiki('Maw-Ray'), src: wiki('m.png') })
  const made = split(t, t.items[0]!, 'Maw-Ray')!
  assert.equal(made.src, wiki('m.png'))
  assert.notEqual(made.id, t.items[0]!.id)
  assert.deepEqual(t.items[0]!.aka, [])
})

test('tables: headers, rowspans, icons and unlinked variants', () => {
  const page = parsePage(`<h1>Game</h1><h2>Enemies</h2><table>
    <tr><th rowspan="2">Name</th><th colspan="2">Seen</th></tr><tr><th>First</th><th>Last</th></tr>
    <tr><td rowspan="2"><img src="/a.png" width="90"><br><a href="/Goomba">Goomba</a><sup>1</sup></td><td>One</td><td>Two</td></tr>
    <tr><td>Three</td><td>Four</td></tr>
    <tr><td><img src="/coin.png" width="18"><br>Cheep-Cheep (pink)</td><td>Five</td><td>Six</td></tr>
    <tr><td colspan="3">Bosses</td></tr></table>`, wiki('Game'))
  const block = page.blocks[0]!
  assert.equal(block.rows.length, 3)
  const t = blank()
  importBlock(t, block, page.url, { name_column: 0, group: 'Game' })
  assert.deepEqual(t.items.map((i) => i.name), ['Goomba', 'Cheep-Cheep (pink)'])
  assert.equal(t.items[0]!.src, wiki('a.png'))
  assert.equal(t.items[1]!.src, undefined)
})

test('private and reserved addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', '::ffff:127.0.0.1', 'fe80::1']) {
    assert.equal(isPublicAddress(ip), false, ip)
  }
  assert.equal(isPublicAddress('8.8.8.8'), true)
  for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://[::1]/', 'file:///etc/passwd', 'http://u:p@example.com/', 'http://example.com:8080/']) {
    assert.throws(() => checkUrl(url), url)
  }
})

test('a hostname resolving to loopback is refused when connecting', async () => {
  await assert.rejects(get('http://localhost/'), (e: any) => /Private/.test(`${e.message} ${e.cause?.message}`))
})

test('only raster images are decoded', () => {
  assert.equal(isRaster(Buffer.from('<svg xmlns="x"><image href="file:///etc/passwd"/></svg>')), false)
  assert.equal(isRaster(Buffer.from('\x89PNG\r\n\x1a\n', 'latin1')), true)
})

test('slides hold every item once and never exceed the size', () => {
  for (const counts of [[1], [47, 40, 77, 111, 66, 44, 33], [3, 4, 5, 25, 2], [500]]) {
    for (const size of [6, 24, 80]) {
      const t = blank()
      counts.forEach((count, g) => {
        for (let i = 0; i < count; i++) upsert(t, { name: `g${g} item ${i}`, group: `g${g}` })
      })
      const slides = makeSlides(t.items, t.groups, size)
      assert.ok(slides.every((s) => s.items.length > 0 && s.items.length <= size))
      const ids = slides.flatMap((s) => s.items.map((i) => i.id))
      assert.equal(ids.length, t.items.length)
      assert.equal(new Set(ids).size, ids.length)
    }
  }
})

test('export keeps every item, across as many images as needed', () => {
  for (const n of [0, 1, 24, 47, 120, 280, 500]) {
    for (const spread of [1, 3, 6]) {
      const t = blank()
      for (let i = 0; i < n; i++) upsert(t, { name: `item ${i}` })
      const ranked = t.tiers.map((tier, x) => ({ tier, items: t.items.filter((_, i) => i % spread === x) }))
      const { pages, columns, cell } = layout(ranked)
      assert.equal(pages.flat().reduce((sum, p) => sum + p.items.length, 0), n)
      for (const page of pages) {
        assert.ok(page.reduce((sum, p) => sum + p.lines * cell + 6, 0) <= 1350 - 110 - 50, `${n}/${spread} overflows`)
        assert.ok(page.every((p) => p.items.length <= p.lines * columns))
      }
    }
  }
})

test('board moves, reorders, and tolerates removed items', () => {
  let rows = move({}, 'i1', 's')
  rows = move(rows, 'i2', 's', 'i1')
  assert.deepEqual(rows.s, ['i2', 'i1'])
  rows = move(rows, 'i1', 'a')
  const t = blank()
  upsert(t, { name: 'one' })
  const { ranked, unranked } = arrange(rows, t.tiers, t.items)
  assert.equal(ranked[1]!.items[0]!.id, 'i1')
  assert.equal(unranked.length, 0)
})
