import Anthropic from '@anthropic-ai/sdk'
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import type { Plan } from '../shared/types.ts'
import { config } from './config.ts'
import { checkSystem, planSystem } from './prompts.ts'
import type { Tool } from './tools.ts'

export const PlanSchema = z.object({
  title: z.string(),
  understanding: z.string(),
  groups: z.array(z.object({ id: z.string(), label: z.string(), included: z.boolean(), note: z.string() })),
  questions: z.array(z.object({ id: z.string(), question: z.string(), options: z.array(z.string()), recommended: z.string() })),
  estimated_items: z.number().int(),
})
export const CheckSchema = z.object({ wrong: z.array(z.number().int()) })

export class BudgetError extends Error {}

export type Call = { signal: AbortSignal; spend: (dollars: number) => void; overBudget: () => boolean }

/** Everything the app needs from a model. Tests pass in their own implementation. */
export type AI = {
  plan(prompt: string, call: Call): Promise<Plan>
  agent(system: string, prompt: string, tools: Tool[], call: Call): Promise<string>
  check(topic: string, labels: string[], sheet: Buffer, call: Call): Promise<number[]>
}

// Dollars per million tokens.
const PRICES: Record<string, { input: number; write: number; read: number; output: number }> = {
  'claude-opus-5-5': { input: 4, write: 5, read: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, write: 2.5, read: 0.1, output: 10 },
}
const SEARCH_PRICE = 0.01
const BETAS = ['server-side-fallback-2026-07-01' as const]
const MAX_TURNS = 45 // the spending limit normally stops a runaway job first

export function anthropicAI(): AI {
  const price = PRICES[config.model]
  if (!price) throw new Error(`MODEL must be one of: ${Object.keys(PRICES).join(', ')}`)
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  function charge(message: Anthropic.Beta.BetaMessage, call: Call) {
    const u = message.usage
    call.spend(
      (u.input_tokens * price!.input +
        (u.cache_creation_input_tokens ?? 0) * price!.write +
        (u.cache_read_input_tokens ?? 0) * price!.read +
        u.output_tokens * price!.output) / 1e6 +
        (u.server_tool_use?.web_search_requests ?? 0) * SEARCH_PRICE,
    )
    if (message.stop_reason === 'refusal') throw new Error('The AI declined this request. Try wording it differently.')
    if (message.stop_reason === 'max_tokens') throw new Error('The AI ran out of room. Try a narrower list.')
  }

  async function structured<S extends z.ZodType>(
    schema: S, system: string, content: string | Anthropic.Beta.BetaContentBlockParam[], call: Call,
  ): Promise<z.infer<S>> {
    if (call.overBudget()) throw new BudgetError()
    const message = await client.beta.messages.create({
      model: config.model,
      max_tokens: 16_000,
      betas: BETAS,
      fallbacks: 'default',
      system,
      output_config: { effort: 'low', format: zodOutputFormat(schema) as any },
      messages: [{ role: 'user', content }],
    }, { signal: call.signal })
    charge(message, call)
    const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    return schema.parse(JSON.parse(text))
  }

  return {
    plan: (prompt, call) => structured(PlanSchema, planSystem(), prompt, call),

    async check(topic, labels, sheet, call) {
      const { wrong } = await structured(CheckSchema, checkSystem, [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: sheet.toString('base64') } },
        { type: 'text', text: `Topic: ${topic}\n${labels.join('\n')}` },
      ], call)
      return wrong
    },

    async agent(system, prompt, tools, call) {
      if (call.overBudget()) throw new BudgetError()
      const custom = tools.map((tool) => ({
        ...betaTool({
          name: tool.name,
          description: tool.description,
          inputSchema: z.toJSONSchema(tool.schema) as any,
          run: (input) => tool.run(input),
        }),
        eager_input_streaming: true,
      }))
      const runner = client.beta.messages.toolRunner({
        model: config.model,
        max_tokens: 32_000,
        max_iterations: MAX_TURNS,
        stream: true,
        betas: BETAS,
        fallbacks: 'default',
        cache_control: { type: 'ephemeral' },
        output_config: { effort: 'medium' },
        system,
        tools: [...custom, { type: 'web_search_20260209', name: 'web_search', max_uses: 8, allowed_callers: ['direct'] }],
        messages: [{ role: 'user', content: prompt }],
      }, { signal: call.signal })

      let last: Anthropic.Beta.BetaMessage | undefined
      for await (const stream of runner) {
        last = await stream.finalMessage()
        charge(last, call)
        if (last.stop_reason !== 'end_turn' && call.overBudget()) throw new BudgetError()
      }
      if (last?.stop_reason !== 'end_turn') return 'I stopped before finishing, so check the list for gaps.'
      // Text before the last search is narration. The summary is what follows it.
      const from = last.content.findLastIndex((b) => b.type !== 'text') + 1
      return last.content.slice(from).map((b) => (b.type === 'text' ? b.text : '')).join('').trim()
    },
  }
}

export function explain(error: unknown) {
  if (error instanceof Anthropic.AuthenticationError) return 'The server API key was rejected.'
  if (error instanceof Anthropic.RateLimitError) return 'Claude is rate limited right now. Try again in a minute.'
  if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) {
    return "This month's Claude API credits are used up."
  }
  if (error instanceof Anthropic.APIConnectionError) return 'Could not reach Claude. Try again.'
  if (error instanceof Anthropic.APIError) return `Claude returned an error (${error.status ?? 'unknown'}). Try again.`
  return error instanceof Error ? error.message : String(error)
}
