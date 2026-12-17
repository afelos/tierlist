// A stand-in for the Gemini API, for the browser tests. It answers with fixed lists, streams them like Google does,
// and can be told to fail in the ways the real one does (POST /control). GET /log lists the requests it got.
import http from 'node:http'

const state = {
  exhausted: [], zero: [], perMinuteOnce: false, rejectThinking: false, rejectSchemaWithTools: false,
  truncateFirstBuild: false, serverErrors: 0, serverErrorStatus: 503, stallWithPages: 0, tooManyToolCalls: 0, log: [],
}
const MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'text-embedding-005']

const PIXAR = ['Toy Story', "A Bug's Life", 'Toy Story 2', 'Monsters, Inc.', 'Finding Nemo', 'The Incredibles', 'Cars', 'Ratatouille', 'WALL-E', 'Up',
  'Toy Story 3', 'Cars 2', 'Brave', 'Monsters University', 'Inside Out', 'The Good Dinosaur', 'Finding Dory', 'Cars 3', 'Coco', 'Incredibles 2', 'Toy Story 4',
  'Onward', 'Soul', 'Luca', 'Turning Red', 'Lightyear', 'Elemental', 'Inside Out 2', 'Elio']
const PIXAR_WIKI = { Up: 'Up (2009 film)', Cars: 'Cars (film)', Brave: 'Brave (2012 film)', Coco: 'Coco (2017 film)', Soul: 'Soul (2020 film)',
  Luca: 'Luca (2021 film)', Onward: 'Onward (film)', Elemental: 'Elemental (2023 film)', Elio: 'Elio (film)', Lightyear: 'Lightyear (film)' }

const ONE_PIECE = {
  Paramecia: ['Gomu Gomu no Mi', 'Bara Bara no Mi', 'Ope Ope no Mi', 'Hana Hana no Mi', 'Yomi Yomi no Mi', 'Ito Ito no Mi', 'Mero Mero no Mi', 'Gura Gura no Mi'],
  Zoan: ['Hito Hito no Mi', 'Tori Tori no Mi, Model: Phoenix', 'Uo Uo no Mi, Model: Seiryu', 'Neko Neko no Mi, Model: Leopard'],
  Logia: ['Mera Mera no Mi', 'Hie Hie no Mi', 'Goro Goro no Mi', 'Yami Yami no Mi', 'Pika Pika no Mi', 'Magu Magu no Mi'],
}

// Forms the way an AI tends to give them: some with the subject's article, some with their own (a redirect), some with none.
const STARTERS = [
  { name: 'Charmander', article: 'Charmander (Pokémon)' }, { name: 'Charizard', article: 'Charizard (Pokémon)' },
  { name: 'Mega Charizard X', article: 'Charizard (Pokémon)' }, { name: 'Mega Charizard Y', article: 'Mega Charizard Y' },
  { name: 'Gigantamax Charizard', article: '' }, { name: 'Venusaur', article: 'Venusaur (Pokémon)' }, { name: 'Mega Venusaur', article: '' },
  { name: 'Alolan Raichu', article: 'Raichu (Pokémon)' },
]

// Many have logos instead of covers on Wikipedia, or names Wikipedia needs "(video game)" for.
const INDIE = ['Hollow Knight', 'Celeste', 'Undertale', 'Stardew Valley', 'Hades', 'Terraria', 'Minecraft', 'Braid', 'Limbo', 'Inside', 'Fez',
  'Super Meat Boy', 'The Binding of Isaac: Rebirth', 'Spelunky', 'Shovel Knight', 'Cuphead', 'Disco Elysium', 'Outer Wilds', 'Return of the Obra Dinn',
  'Papers, Please', 'Slay the Spire', 'Dead Cells', 'Into the Breach', 'FTL: Faster Than Light', 'Bastion', 'Transistor', 'Hotline Miami', 'Deltarune',
  'Hyper Light Drifter', 'Ori and the Blind Forest', 'Journey', 'Firewatch', 'The Stanley Parable', 'Oxenfree', 'Night in the Woods', 'Inscryption',
  'Vampire Survivors', 'Balatro', 'Among Us', 'Fall Guys', 'Subnautica', "Don't Starve", 'RimWorld', 'Factorio', 'Darkest Dungeon', 'Tunic', 'The Witness',
  'Superhot', 'Unpacking', 'Blasphemous', 'Noita', 'To the Moon', 'Stray', 'Pentiment', 'Hob']

// Obscure for English Wikipedia: many have no article, or one that's about something broader. Wikipedia titles as an AI
// tends to give them: some right, some guessed, some empty.
const DOMINICAN = [
  ['Mangú', 'Mangú (food)'], ['Sancocho', 'Sancocho'], ['La Bandera Dominicana', 'La bandera dominicana'], ['Mofongo', 'Mofongo'],
  ['Chicharrón', 'Chicharrón'], ['Tostones', 'Tostones'], ['Habichuelas con dulce', 'Habichuelas con dulce'], ['Pastelón', 'Pastelón'],
  ['Locrio', 'Locrio'], ['Moro de guandules', ''], ['Chivo guisado', ''], ['Pica pollo', ''], ['Yaniqueque', 'Johnnycake'], ['Quipe', 'Kibbeh'],
  ['Pastelitos', ''], ['Chimichurri burger', ''], ['Yuca frita', ''], ['Majarete', 'Majarete'], ['Morir soñando', 'Morir soñando'],
  ['Mamajuana', 'Mamajuana'], ['Concón', 'Concón'], ['Asopao', 'Asopao'], ['Domplines', ''], ['Bollitos de yuca', ''], ['Catibía', ''],
  ['Casabe', 'Cassava bread'], ['Jalao', ''], ['Dulce de coco', ''], ['Bizcocho dominicano', 'Dominican cake'], ['Los tres golpes', ''],
  ['Mondongo', 'Mondongo'], ['Salami frito', ''], ['Longaniza', 'Longaniza'], ['Maíz caqueao', ''], ['Chenchén', ''], ['Pescado con coco', ''],
  ['Lambí guisado', ''], ['Pasteles en hoja', 'Pasteles'], ['Bacalao guisado', ''], ['Guanimos', ''], ['Arroz con leche', 'Rice pudding'],
  ['Habichuelas guisadas', ''], ['Pan de agua', ''], ['Dulce de leche cortada', ''], ['Bacalaíto', 'Bacalaítos'], ['Tayota guisada', ''],
]

const send = (res, status, body) => {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type,x-goog-api-key',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  })
  res.end(JSON.stringify(body))
}

const answer = (text, finishReason = 'STOP', read = []) => ({
  candidates: [{
    content: { role: 'model', parts: [{ text }] },
    finishReason,
    urlContextMetadata: { urlMetadata: read.map((u) => ({ retrievedUrl: u, urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' })) },
  }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 100, totalTokenCount: 200 },
})

/** Sends an answer the way streamGenerateContent?alt=sse does: in parts, a moment apart. */
async function stream(res, full) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' })
  const text = full.candidates[0].content.parts[0].text
  const pieces = 4
  const size = Math.ceil(text.length / pieces) || 1
  for (let i = 0; i < pieces; i++) {
    const last = i === pieces - 1
    const chunk = {
      candidates: [{
        content: { role: 'model', parts: [{ text: text.slice(i * size, (i + 1) * size) }] },
        ...(last ? { finishReason: full.candidates[0].finishReason, urlContextMetadata: full.candidates[0].urlContextMetadata } : {}),
      }],
      ...(last ? { usageMetadata: full.usageMetadata } : {}),
    }
    res.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`)
    await new Promise((r) => setTimeout(r, 150))
  }
  res.end()
}

const quota = (daily, limit = daily ? 20 : 5) => ({
  error: {
    code: 429, status: 'RESOURCE_EXHAUSTED',
    message: `You exceeded your current quota, please check your plan and billing details. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${limit}`,
    details: [
      { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId: daily ? 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' : 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: daily ? '51s' : '2s' },
    ],
  },
})

const simple = (name) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')

/** The numbered candidates the app sent, in order. */
function candidatesIn(text) {
  const block = text.split(/Candidates the app collected from the catalog pages \(\d+\):\n/)[1]
  if (!block) return []
  return block.split('\n\n')[0].split('\n').map((line) => line.replace(/^\d+\. /, '').replace(/ \(from: [^)]*\)$/, ''))
}

function kindOf(system) {
  if (system.startsWith('You interpret')) return 'plan'
  if (system.startsWith('You choose the items')) return 'build'
  if (system.startsWith('You check pictures')) return 'check'
  if (system.startsWith('You fix')) return 'fix'
  return 'other'
}

const plan = (fields) => answer(JSON.stringify({ more_wikis: [], questions: [], item_kind: '', tiers: [], ...fields }))
const noChange = { remove: [], rename: [], add: [], new_picture: [], title: '', tiers: [], slide_size: 0 }
const requested = (text) => text.split('Requested change:').at(-1)

function script(kind, text) {
  if (kind === 'plan') {
    if (/one piece|devil fruit/i.test(text)) {
      return plan({
        title: 'One Piece Devil Fruits', understanding: 'Every Devil Fruit in One Piece, by type.', fan_wiki: 'https://onepiece.fandom.com',
        groups: Object.keys(ONE_PIECE).map((label) => ({ label, included: true, note: '', sources: [] })), estimated_items: 18,
      })
    }
    if (/pok[eé]mon|starter/i.test(text)) {
      return plan({
        title: 'Starter Pokémon and their forms', understanding: 'Starter Pokémon with their Mega and other forms.',
        fan_wiki: 'https://bulbapedia.bulbagarden.net', more_wikis: ['https://pokemon.fandom.com'],
        groups: [{ label: 'Starters', included: true, note: '', sources: [] }], estimated_items: 8,
      })
    }
    if (/indie/i.test(text)) {
      return plan({
        title: 'The Best Indie Games', understanding: 'A curated list of the best indie games.', fan_wiki: '',
        groups: [{ label: 'Indie games', included: true, note: '', sources: [] }], estimated_items: INDIE.length, item_kind: 'video game',
        tiers: /haven.?t played/i.test(text) ? ['S', 'A', 'B', 'C', 'D', 'F', "Haven't played"] : [],
      })
    }
    if (/dominican/i.test(text)) {
      return plan({
        title: 'Dominican Foods', understanding: '50 traditional Dominican foods.', fan_wiki: '',
        groups: [{ label: 'Dishes', included: true, note: '', sources: ['https://en.wikipedia.org/wiki/Dominican_Republic_cuisine'] }],
        estimated_items: DOMINICAN.length, item_kind: 'food', wiki_language: 'es',
      })
    }
    if (/paper mario/i.test(text)) {
      return plan({
        title: 'Paper Mario Enemies', understanding: 'Every enemy in Paper Mario.', fan_wiki: 'https://www.mariowiki.com', item_kind: 'enemy',
        groups: [{ label: 'Paper Mario', included: true, note: '', sources: ['https://www.mariowiki.com/Paper_Mario_bestiary'] }], estimated_items: 120,
      })
    }
    if (/zombies/i.test(text)) {
      return plan({
        title: 'Call of Duty Zombies Maps', understanding: 'Every Zombies map.', fan_wiki: 'https://callofduty.fandom.com',
        // A page the app can't read itself (no CORS), so the AI reads it.
        groups: [{ label: 'Maps', included: true, note: '', sources: ['https://example.com/zombies-maps'] }], estimated_items: 6,
      })
    }
    return plan({
      title: 'Pixar Feature Films', understanding: 'Every feature film released by Pixar Animation Studios.', fan_wiki: '',
      groups: [{ label: 'Pixar films', included: true, note: '', sources: [/third time/.test(text) ? 'https://example.com/pixar-films' : 'https://en.wikipedia.org/wiki/List_of_Pixar_films'] }],
      questions: [{ question: 'Include short films?', options: ['No, features only', 'Yes, shorts too'], recommended: 'No, features only' }],
      estimated_items: 29, item_kind: 'film',
      tier_theme: { name: 'Pixar', tiers: ['To Infinity', 'Luxo Lamp', 'Toy Box', 'Yard Sale', 'Junkyard'] },
    })
  }
  if (kind === 'build') {
    const groups = [...(text.match(/Groups to cover now: (.*)/)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1])
    const read = [...text.matchAll(/^https:\/\/\S+$/gm)].map((m) => m[0])
    const candidates = candidatesIn(text)
    // Like the real AI with a big catalog: it misses a lot the first time, then finds more when asked what's missing.
    if (groups.includes('Paper Mario')) {
      const enemies = candidates.map((name, i) => [name, i + 1]).filter(([n]) => /goomba|koopa|bob-omb|shy guy|bill|bones|fuzzy|boo|lakitu|spiny|magikoopa|piranha/i.test(n))
      const missing = text.includes('a lot is missing')
      return answer(JSON.stringify({ picked: [{ group: 'Paper Mario', numbers: enemies.slice(0, missing ? 12 : 8).map(([, n]) => n) }], renamed: [], others: [], note: '' }), 'STOP', read)
    }
    let items = groups.flatMap((group) => {
      if (ONE_PIECE[group]) return ONE_PIECE[group].map((name) => ({ name, group, article: '', wiki: '' }))
      if (group === 'Starters') return STARTERS.map((s) => ({ ...s, group, wiki: '' }))
      // Like a real answer: Wikipedia titles for some, plain (sometimes ambiguous) names for others.
      if (group === 'Indie games') return INDIE.map((name, i) => ({ name, group, article: '', wiki: i % 2 ? name : '' }))
      if (group === 'Dishes') return DOMINICAN.map(([name, wiki]) => ({ name, group, article: '', wiki }))
      if (group === 'Maps') return ['Nacht der Untoten', 'Kino der Toten', 'Der Riese', 'Mob of the Dead', 'Origins', 'Shadows of Evil'].map((name) => ({ name, group, article: name, wiki: '' }))
      return PIXAR.map((name) => ({ name, group, article: '', wiki: PIXAR_WIKI[name] ?? name }))
    })
    const already = text.includes('cut off')
    if (already) {
      const listed = (text.split('continue with the rest only:\n')[1] ?? '').split('\n')[0].split(', ').map(simple)
      items = items.filter((i) => !listed.includes(simple(i.name)))
    }
    // Items that are among the candidates are picked by number; the rest come as others, as the prompt asks.
    const numbers = new Map(candidates.map((name, i) => [simple(name), i + 1]))
    const picked = new Map()
    const others = []
    for (const item of items) {
      const n = numbers.get(simple(item.name))
      if (n) picked.set(item.group, [...(picked.get(item.group) ?? []), n])
      else others.push(item)
    }
    const reply = { picked: [...picked].map(([group, numbers]) => ({ group, numbers })), renamed: [], others, note: '' }
    if (state.truncateFirstBuild && !already) {
      const json = JSON.stringify(reply)
      return answer(json.slice(0, Math.floor(json.length * 0.6)), 'MAX_TOKENS', read)
    }
    return answer(JSON.stringify(reply), 'STOP', read)
  }
  if (kind === 'check') return answer(JSON.stringify({ wrong: /Pixar Feature/.test(text) ? [3] : [] }))
  if (kind === 'fix') {
    const change = requested(text)
    if (/missing a lot/i.test(change)) return answer(JSON.stringify({ ...noChange, reply: 'Looking for the missing enemies.', find_more: true }))
    if (/working on it/i.test(change)) return answer(JSON.stringify({ reply: "Yes, I'm still working on it.", ...noChange }))
    if (/mega/i.test(change)) {
      const megas = [...text.matchAll(/^(i\d+) \| (Mega [^|]+)/gm)].map((m) => ({ id: m[1], article: 'Charizard (Pokémon)', wiki: '' }))
      return answer(JSON.stringify({ ...noChange, reply: 'Looking for new pictures of the Mega forms.', new_picture: megas }))
    }
    const ids = [...text.matchAll(/^(i\d+) \| ([^|]+)/gm)]
    return answer(JSON.stringify({
      ...noChange,
      reply: 'Added Hoppers, removed the first item, renamed the second, and changed the tiers.',
      remove: [ids[0]?.[1]], rename: [{ id: ids[1]?.[1], name: `${ids[1]?.[2].trim()} (renamed)` }],
      add: [{ name: 'Hoppers', group: 'Pixar films', article: '', wiki: 'Hoppers (film)' }],
      tiers: ['Masterpiece', 'Great', 'Fine', 'Skip'],
    }))
  }
  return answer('{}')
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {})
  const url = new URL(req.url, 'http://x')
  let body = ''
  for await (const chunk of req) body += chunk
  if (url.pathname === '/control') {
    Object.assign(state, JSON.parse(body || '{}'))
    return send(res, 200, { ...state, log: undefined })
  }
  if (url.pathname === '/log') return send(res, 200, state.log)
  if (req.headers['x-goog-api-key'] !== 'test-key') {
    return send(res, 400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.' } })
  }
  if (url.pathname === '/v1beta/models') {
    return send(res, 200, { models: MODELS.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: m.startsWith('text') ? ['embedContent'] : ['generateContent'] })) })
  }

  const match = url.pathname.match(/models\/([^:]+):(generateContent|streamGenerateContent)/)
  if (!match) return send(res, 404, { error: { code: 404, message: 'Not found' } })
  const [, model, method] = match
  const request = JSON.parse(body)
  const system = request.systemInstruction?.parts?.[0]?.text ?? ''
  const text = request.contents?.[0]?.parts?.filter((p) => p.text).map((p) => p.text).join('\n') ?? ''
  const entry = {
    kind: kindOf(system), model, streamed: method === 'streamGenerateContent', tools: !!request.tools?.length,
    schema: !!request.generationConfig?.responseSchema, thinking: !!request.generationConfig?.thinkingConfig,
    images: request.contents?.[0]?.parts?.filter((p) => p.inlineData).length ?? 0, at: Date.now(),
  }
  state.log.push(entry)

  if (state.zero.includes(model)) return send(res, 429, quota(true, 0))
  if (state.exhausted.includes(model)) return send(res, 429, quota(true))
  if (state.perMinuteOnce) {
    state.perMinuteOnce = false
    return send(res, 429, quota(false))
  }
  if (state.serverErrors > 0) {
    state.serverErrors--
    if (state.serverErrorStatus === 500) return send(res, 500, { error: { code: 500, status: 'INTERNAL', message: 'An internal error has occurred. Please retry.' } })
    return send(res, 503, { error: { code: 503, status: 'UNAVAILABLE', message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' } })
  }
  // Google's page reader stuck on a site: the request stays open and nothing arrives.
  if (state.stallWithPages > 0 && entry.tools) {
    state.stallWithPages--
    req.on('close', () => undefined)
    return
  }
  if (state.rejectThinking && entry.thinking) return send(res, 400, { error: { code: 400, message: 'Thinking level is not supported for this model.' } })
  if (state.rejectSchemaWithTools && entry.schema && entry.tools) {
    return send(res, 400, { error: { code: 400, message: "Tool use with a response mime type: 'application/json' is unsupported" } })
  }
  // The AI reading page after page until Google stops it, with no answer.
  if (state.tooManyToolCalls > 0 && entry.tools && entry.kind === 'fix') {
    state.tooManyToolCalls--
    const stuck = answer('', 'TOO_MANY_TOOL_CALLS')
    return entry.streamed ? stream(res, stuck) : send(res, 200, stuck)
  }
  if (entry.kind === 'build') entry.candidates = Number(text.match(/Candidates the app collected from the catalog pages \((\d+)\)/)?.[1] ?? 0)
  const full = script(entry.kind, text)
  return entry.streamed ? stream(res, full) : send(res, 200, full)
})

export function startMock(port = 8790) {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}

if (import.meta.url === `file://${process.argv[1]}`) startMock(Number(process.env.PORT ?? 8790)).then(() => console.log('fake gemini on 8790'))
