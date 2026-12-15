import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseJson } from '../lite/src/gemini.ts'
import { readFile } from '../lite/src/share.ts'
import { normalize, pathKey, smaller, target } from '../lite/src/wiki.ts'

test('parses fenced JSON and rescues answers cut off part way through a list', () => {
  assert.deepEqual(parseJson('```json\n{"a": [1, 2]}\n```'), { a: [1, 2] })
  const full = JSON.stringify({ items: [{ name: 'Goomba', group: 'SM64' }, { name: 'Boo', group: 'SM64' }, { name: 'Thwomp', group: 'SM64' }], note: '' })
  const cut = full.slice(0, full.indexOf('Thwomp') + 3)
  assert.deepEqual(parseJson(cut), { items: [{ name: 'Goomba', group: 'SM64' }, { name: 'Boo', group: 'SM64' }] })
  // A comma inside a string is not a place to cut.
  const tricky = '{"items": [{"name": "Monsters, Inc."}, {"name": "Up, the'
  assert.deepEqual(parseJson(tricky), { items: [{ name: 'Monsters, Inc.' }] })
  assert.equal(parseJson('no json here'), undefined)
})

test('knows which wikis to ask through their API and which to read as pages', () => {
  assert.deepEqual(target('https://en.wikipedia.org/wiki/Toy_Story_2'), { api: 'https://en.wikipedia.org/w/api.php', title: 'Toy Story 2' })
  assert.deepEqual(target('https://zelda.fandom.com/wiki/Ganon'), { api: 'https://zelda.fandom.com/api.php', title: 'Ganon' })
  assert.deepEqual(target('https://bulbapedia.bulbagarden.net/wiki/Pikachu_(Pok%C3%A9mon)'), {
    api: 'https://bulbapedia.bulbagarden.net/w/api.php',
    title: 'Pikachu (Pokémon)',
  })
  // Mario Wiki asks bots to stay off its API, so its articles are read instead.
  assert.deepEqual(target('https://www.mariowiki.com/Goomba'), { html: 'https://www.mariowiki.com/Goomba' })
  assert.equal(target('http://example.com/x'), undefined)
  assert.equal(target('not a url'), undefined)
})

test('asks for small thumbnails and matches names loosely', () => {
  assert.equal(
    smaller('https://mario.wiki.gallery/images/thumb/a/a9/ChainChompMP8.png/1200px-ChainChompMP8.png'),
    'https://mario.wiki.gallery/images/thumb/a/a9/ChainChompMP8.png/320px-ChainChompMP8.png',
  )
  assert.equal(smaller('https://upload.wikimedia.org/wikipedia/en/thumb/a/ab/X.jpg/220px-X.jpg'), 'https://upload.wikimedia.org/wikipedia/en/thumb/a/ab/X.jpg/220px-X.jpg')
  assert.equal(normalize('The Pokémon (2019 film)'), normalize('pokemon'))
  assert.equal(normalize("Strollin' Stu"), normalize('Strollin Stu'))
  assert.equal(pathKey('/wiki/Chain_Chomp', 'https://www.mariowiki.com/Super_Mario_64'), pathKey('https://www.mariowiki.com/wiki/Chain%20Chomp', 'https://x'))
})

test('shared files only let expected, safe values through', async () => {
  const shared = {
    v: 1,
    title: 'Pixar',
    prompt: 'All the Pixar movies',
    groups: ['Films'],
    tiers: [['S', '#ff0000'], ['A', 'red; background:url(x)']],
    size: 9999,
    items: [
      ['Up', [0, 7], 'https://upload.wikimedia.org/up.jpg', 'javascript:alert(1)'],
      ['Coco', [0], 'http://insecure.example/coco.jpg', ''],
    ],
    photos: { 0: 'data:image/png;base64,AAAA', 1: 'data:text/html;base64,PHNjcmlwdD4=' },
  }
  const result = await readFile(new File([JSON.stringify(shared)], 'x.tierlist.json'))
  assert.equal(result.size, 120)
  assert.deepEqual(result.tiers, [['S', '#ff0000'], ['A', '#ced4da']])
  assert.deepEqual(result.items[0], ['Up', [0], 'https://upload.wikimedia.org/up.jpg', ''])
  assert.equal(result.items[1]![2], '')
  assert.deepEqual(Object.keys(result.photos!), ['0'])
  await assert.rejects(readFile(new File(['{"v":2}'], 'x.json')), /isn't a tier list/)
})
