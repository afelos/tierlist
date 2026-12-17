import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseJson } from '../lite/src/gemini.ts'
import { readFile } from '../lite/src/share.ts'
import { aboutPokemon, match, tokens } from '../lite/src/pokemon.ts'
import { chooseSystem, scopeText } from '../lite/src/prompts.ts'
import { fileName, formFile, formWords, normalize, pathKey, smaller, target } from '../lite/src/wiki.ts'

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

test('tells forms from their subject and picks the form\'s own file', () => {
  assert.deepEqual(formWords('Mega Charizard X', 'Charizard (Pokémon)'), ['mega', 'x'])
  assert.deepEqual(formWords('Alolan Raichu', 'Raichu (Pokémon)'), ['alolan'])
  // The same thing under its page's title, or a page that isn't about it, is not a form.
  assert.equal(formWords('Charizard', 'Charizard (Pokémon)'), undefined)
  assert.equal(formWords('Pokémon Red', 'Pokémon Red, Blue, and Yellow'), undefined)
  assert.equal(formWords('Hito Hito no Mi, Model: Nika', 'Gomu Gomu no Mi'), undefined)

  const files = [
    'File:0006Charizard.png', 'File:0006Charizard-Mega X.png', 'File:0006Charizard-Mega Y.png', 'File:0006Charizard-Gigantamax.png',
    'File:Mega Charizard X Pokémon Picross.png', 'File:Red Mega Charizard X PO.png', 'File:Bag Charizardite X Champs Sprite.png',
    'File:Leon Gigantamax Charizard.png', 'File:Charizard cry.ogg',
  ]
  const pick = (name: string) => formFile(name, 'Charizard (Pokémon)', files, '0006Charizard.png')
  assert.equal(pick('Mega Charizard X'), 'File:0006Charizard-Mega X.png')
  assert.equal(pick('Mega Charizard Y'), 'File:0006Charizard-Mega Y.png')
  assert.equal(pick('Gigantamax Charizard'), 'File:0006Charizard-Gigantamax.png')
  assert.equal(pick('Shiny Charizard'), undefined)
  // "Alolan" matches "Alola"; words in brackets choose between breeds.
  assert.equal(formFile('Alolan Raichu', 'Raichu (Pokémon)', ['File:0026Raichu.png', 'File:0026Raichu-Alola.png'], '0026Raichu.png'), 'File:0026Raichu-Alola.png')
  const tauros = ['File:0128Tauros-Paldea Combat.png', 'File:0128Tauros-Paldea Blaze.png', 'File:0128Tauros-Paldea Aqua.png']
  assert.equal(formFile('Paldean Tauros (Blaze Breed)', 'Tauros (Pokémon)', tauros, '0128Tauros.png'), 'File:0128Tauros-Paldea Blaze.png')
})

test('names the picture file an item shows, for the fix prompt', () => {
  assert.equal(fileName('https://archives.bulbagarden.net/media/upload/thumb/3/38/0006Charizard.png/320px-0006Charizard.png'), '0006Charizard.png')
  assert.equal(fileName('https://static.wikia.nocookie.net/onepiece/images/a/ab/Gomu_Gomu_no_Mi.png/revision/latest/scale-to-width-down/320?cb=1'), 'Gomu_Gomu_no_Mi.png')
})

test('matches Pokémon names and forms to PokeAPI entries', () => {
  const ids: Record<string, number> = {
    charizard: 6, raichu: 26, 'nidoran-f': 29, farfetchd: 83, 'mr-mime': 122, porygon2: 233, 'giratina-altered': 487,
    'basculin-red-striped': 550, 'urshifu-single-strike': 892, 'giratina-origin': 10007, 'venusaur-mega': 10033,
    'charizard-mega-x': 10034, 'charizard-mega-y': 10035, 'raichu-alola': 10100, 'greninja-ash': 10117, 'charizard-gmax': 10196,
    'typhlosion-hisui': 10233, 'tauros-paldea-combat-breed': 10250, 'tauros-paldea-blaze-breed': 10251,
  }
  // Built the way the app builds them from PokeAPI's list.
  const entries = Object.entries(ids).map(([slug, id]) => ({ slug: tokens(slug.replace(/-/g, ' ')), id }))
  const id = (name: string) => match(entries, name)?.id
  assert.equal(id('Charizard'), 6)
  assert.equal(id('Mega Charizard X'), 10034)
  assert.equal(id('Charizard (Mega Y)'), 10035)
  assert.equal(id('Gigantamax Charizard'), 10196)
  assert.equal(id('Mega Venusaur'), 10033)
  assert.equal(id('Alolan Raichu'), 10100)
  assert.equal(id('Hisuian Typhlosion'), 10233)
  assert.equal(id('Paldean Tauros (Blaze Breed)'), 10251)
  assert.equal(id('Ash-Greninja'), 10117)
  assert.equal(id('Giratina'), 487)
  assert.equal(id('Giratina (Origin Forme)'), 10007)
  assert.equal(id('Urshifu'), 892)
  assert.equal(id("Farfetch'd"), 83)
  assert.equal(id('Mr. Mime'), 122)
  assert.equal(id('Porygon2'), 233)
  assert.equal(id('Nidoran♀'), 29)
  // Not Pokémon, or not a form that exists: no match rather than a wrong one.
  assert.equal(id('Pokémon Red'), undefined)
  assert.equal(id('Shiny Charizard'), undefined)
  assert.equal(id('Ash Ketchum'), undefined)
  assert.ok(aboutPokemon('starter Pokemon and their forms https://bulbapedia.bulbagarden.net'))
  assert.ok(!aboutPokemon('Every Pixar movie'))
})

test('tells the AI which choices the person made, and which wins when they disagree', () => {
  const list = {
    prompt: '50 Dominican foods', title: 'Dominican foods',
    plan: {
      title: 'Dominican foods', understanding: '50 dishes', estimated_items: 50,
      groups: [{ id: 'g1', label: 'Dishes', included: true, note: '', sources: [] }, { id: 'g2', label: 'Beverages', included: false, note: '', sources: [] }],
      questions: [{ id: 'q1', question: 'Include drinks?', options: ['No', 'Yes'], recommended: 'No' }],
    },
    confirmation: { included: ['g1', 'g2'], answers: { q1: 'No' }, note: '' },
  } as any
  const scope = JSON.parse(scopeText(list))
  assert.deepEqual(scope.included_groups, [{ group: 'Dishes', by: 'suggested' }, { group: 'Beverages', by: 'person' }])
  assert.deepEqual(scope.answers, [{ question: 'Include drinks?', answer: 'No', by: 'suggested' }])
  list.confirmation.answers.q1 = 'Yes'
  assert.equal(JSON.parse(scopeText(list)).answers[0].by, 'person')
  assert.match(chooseSystem(), /note wins, then what the person chose themselves/)
})

test('keeps namesakes out of photo searches', async () => {
  const { topicWords } = await import('../lite/src/wiki.ts')
  assert.deepEqual(topicWords('50 Dominican Foods', 'food', 'Dishes'), ['dominican', 'foods', 'food', 'dishes'])
  assert.deepEqual(topicWords('The best indie games of all time', 'video game'), ['indie', 'games', 'video', 'game'])
})

test('tier styles: extra rows asked for survive, and restyling keeps what is ranked', async () => {
  const { STYLES, labelsOf, restyle, stylesFor } = await import('../lite/src/tierStyles.ts')
  const glitz = STYLES.find((s) => s.id === 'glitz')!
  assert.deepEqual(labelsOf(glitz, ['S', 'A', 'B', 'C', 'D', 'F', "Haven't played"]).slice(-2), ['Booed Off', "Haven't played"])
  assert.deepEqual(labelsOf(glitz, ['Masterpiece', 'Great']), glitz.labels)
  const tiers = [{ id: 's', label: 'S', color: '#f00' }, { id: 'a', label: 'A', color: '#0f0' }]
  const renamed = restyle(tiers, ['Legendary', 'Heroic', 'Epic'])
  assert.deepEqual(renamed.map((t) => [t.id, t.label]).slice(0, 2), [['s', 'Legendary'], ['a', 'Heroic']])
  assert.equal(renamed[0]!.color, '#f00')
  assert.equal(renamed.length, 3)
  const plan = { tier_theme: { name: 'Hollow Knight', tiers: ['Radiant', 'Ascended', 'Attuned'] } } as never
  assert.equal(stylesFor(plan)[0]!.name, 'Hollow Knight')
  assert.equal(stylesFor(undefined)[0]!.id, 'classic')
})

test('catalog names: numbered repeats, code names and link noise are dropped', async () => {
  const { cleanNames } = await import('../lite/src/wiki.ts')
  assert.deepEqual(cleanNames(['Goomba', 'Bowser (1)', 'Bowser (2)', 'BTL_ZAKO_LV1', 'goomba', 'Category:Enemies', 'edit', 'Spiked Goomba']),
    ['Goomba', 'Bowser', 'Enemies', 'Spiked Goomba'])
})
