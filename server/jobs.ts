import type { Confirmation, Job, Template, TemplateView } from '../shared/types.ts'
import { type AI, BudgetError, type Call, explain } from './ai.ts'
import { config } from './config.ts'
import { templates, usage, type User } from './db.ts'
import { contactSheet, download, pool } from './images.ts'
import * as prompts from './prompts.ts'
import { createTools, fillFromWikipedia } from './tools.ts'

export class UserError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

type Running = Job & { userId: string; spent: number; allowance: number; controller: AbortController }
type Work = { t: Template; job: Running; call: Call; save: () => void; log: (line: string) => void }

const SHEET = 30
const MAX_RUNNING = 4

export function createJobs(ai: AI | undefined) {
  const running = new Map<string, Running>()

  // Anything left mid-job belongs to a previous process.
  for (const t of templates.all()) {
    if (t.status !== 'planning' && t.status !== 'building') continue
    t.status = t.items.length ? 'ready' : 'error'
    if (t.items.length) t.messages.push({ role: 'ai', text: 'The server restarted while I was working, so this may be incomplete.', at: Date.now() })
    else t.error = 'The server restarted while working on this. Try again.'
    templates.save(t)
  }

  /** Money this job may use: what's left after spend, and after what other running jobs may still use. */
  function allowance(user: User) {
    const jobs = [...running.values()]
    const held = (list: Running[]) => list.reduce((sum, j) => sum + Math.max(0, j.allowance - j.spent), 0)
    const everyone = config.monthlyLimit - usage.spent() - held(jobs)
    const person = user.limit - usage.spent(user.id) - held(jobs.filter((j) => j.userId === user.id))
    if (everyone < 0.05) throw new UserError("The app's AI budget for this month is used up.", 402)
    if (person < 0.05) throw new UserError('You have used your AI allowance for this month.', 402)
    return Math.min(config.jobLimit, everyone, person)
  }

  function ensureFree(id: string) {
    if (running.has(id)) throw new UserError('The AI is already working on this list. Give it a moment.', 409)
  }

  function ensureCanStart(user: User) {
    if (!ai) throw new UserError('The AI is not set up yet: the server needs an API key.', 503)
    if (running.size >= MAX_RUNNING) throw new UserError('The AI is busy with other lists. Try again in a minute.', 429)
    return allowance(user)
  }

  function start(t: Template, user: User, step: string, work: (w: Work) => Promise<void>) {
    ensureFree(t.id)
    const job: Running = {
      step, log: [], startedAt: Date.now(),
      userId: user.id, spent: 0, allowance: ensureCanStart(user), controller: new AbortController(),
    }
    const call: Call = {
      signal: job.controller.signal,
      spend(dollars) {
        job.spent += dollars
        usage.add(user.id, dollars)
      },
      overBudget: () => job.spent >= job.allowance,
    }
    running.set(t.id, job)
    t.error = undefined
    const save = () => {
      // A template deleted mid-job must not come back.
      if (running.get(t.id) === job) templates.save(t)
    }
    save()
    const log = (line: string) => job.log.push(line)

    void work({ t, job, call, save, log })
      .catch((error) => {
        const message = job.controller.signal.aborted ? 'Stopped.'
          : error instanceof BudgetError ? 'I reached the spending limit, so I stopped here.'
          : explain(error)
        console.error(`[job ${t.id}]`, message)
        if (t.items.length) {
          t.status = 'ready'
          t.messages.push({ role: 'ai', text: `${message} What was done so far is saved.`, at: Date.now() })
        } else {
          t.status = 'error'
          t.error = message
        }
        save()
      })
      .finally(() => {
        if (running.get(t.id) === job) running.delete(t.id)
      })
  }

  async function preparePictures({ t, job, call, save, log }: Work) {
    await fillFromWikipedia(t, call.signal).catch((error) => log(`Wikipedia pictures unavailable: ${error.message}`))
    call.signal.throwIfAborted()

    const wanted = t.items.filter((i) => i.src && !i.image)
    let done = 0
    await pool(wanted, 6, async (item) => {
      for (let src = item.src; src && !call.signal.aborted; src = item.src) {
        try {
          item.image = await download(src, call.signal)
          break
        } catch (error) {
          if (call.signal.aborted) break
          log(`Couldn't download a picture for ${item.name}: ${(error as Error).message}`)
          // Not marked rejected: a failed download says nothing about whether the picture is right.
          item.src = item.alts.shift()
        }
      }
      job.step = `Getting pictures (${++done}/${wanted.length})`
      if (done % 15 === 0) save()
    })
    call.signal.throwIfAborted()
    save()

    const unchecked = t.items.filter((i) => i.image && !i.checked)
    if (!unchecked.length || call.overBudget()) return
    job.step = `Checking ${unchecked.length} pictures`
    const sheets = Array.from({ length: Math.ceil(unchecked.length / SHEET) }, (_, i) => unchecked.slice(i * SHEET, (i + 1) * SHEET))
    await pool(sheets, 3, async (items) => {
      const labels = items.map((i, n) => `${n + 1}. ${i.name}${i.groups.length ? ` (${i.groups.join(', ')})` : ''}`)
      const wrong = new Set(await ai!.check(`${t.title} (${t.prompt})`, labels, await contactSheet(items), call))
      items.forEach((item, n) => {
        item.checked = true
        if (!wrong.has(n + 1)) return
        log(`Rejected a wrong picture for ${item.name}`)
        if (item.src) item.rejected.push(item.src)
        item.src = item.image = undefined
      })
    })
    save()
  }

  /** Running out of budget still leaves a usable list, so its pictures get downloaded either way. */
  async function research(system: string, prompt: string, { t, call, save, log }: Work) {
    try {
      const tools = createTools({ t, signal: call.signal, log, changed: save })
      return await ai!.agent(system, prompt, tools, call)
    } catch (error) {
      if (error instanceof BudgetError && t.items.length) return 'I reached the spending limit, so this may be incomplete.'
      throw error
    }
  }

  return {
    ensureFree,
    ensureCanStart,

    plan(t: Template, user: User, correction = '') {
      const request = [t.prompt, correction && t.plan && `You understood it as: ${t.plan.understanding}`, correction && `Correction: ${correction}`]
        .filter(Boolean).join('\n\n')
      t.status = 'planning'
      start(t, user, 'Working out what you mean', async ({ call, save }) => {
        const plan = await ai!.plan(request, call)
        for (const q of plan.questions) if (!q.options.includes(q.recommended)) q.recommended = q.options[0] ?? ''
        t.plan = plan
        t.title = plan.title
        if (correction) t.prompt = `${t.prompt}\n${correction}`
        t.status = 'confirm'
        save()
      })
    },

    build(t: Template, user: User, confirmation: Confirmation) {
      t.status = 'building'
      t.confirmation = confirmation
      t.items = []
      t.groups = t.plan!.groups.filter((g) => confirmation.included.includes(g.id)).map((g) => g.label)
      start(t, user, 'Researching', async (work) => {
        const { job, call, save } = work
        const summary = await research(prompts.researchSystem(), prompts.researchPrompt(t), work)
        if (!t.items.length) throw new Error(summary || "I couldn't find a good source for that. Try wording it differently.")
        await preparePictures(work)

        const missing = t.items.filter((i) => !i.image)
        if (missing.length && !call.overBudget()) {
          job.step = `Finding ${missing.length} missing pictures`
          await research(prompts.researchSystem(), prompts.repairPrompt(t, missing), work)
          await preparePictures(work)
        }
        const left = t.items.filter((i) => !i.image).length
        const note = left ? `\n${left} ${left === 1 ? 'item has' : 'items have'} no picture. Tell me if you know where to find one.` : ''
        t.messages.push({ role: 'ai', text: summary + note, at: Date.now() })
        t.status = 'ready'
        save()
      })
    },

    edit(t: Template, user: User, request: string) {
      ensureFree(t.id)
      ensureCanStart(user)
      templates.snapshot(t)
      const prompt = prompts.editPrompt(t, request)
      t.messages.push({ role: 'user', by: user.name, text: request, at: Date.now() })
      start(t, user, 'Fixing it', async (work) => {
        const summary = await research(prompts.editSystem(), prompt, work)
        await preparePictures(work)
        t.messages.push({ role: 'ai', text: summary || 'Done.', at: Date.now() })
        work.save()
      })
    },

    cancel(id: string) {
      running.get(id)?.controller.abort()
    },

    forget(id: string) {
      running.get(id)?.controller.abort()
      running.delete(id)
    },

    view(t: Template): TemplateView {
      const job = running.get(t.id)
      return {
        ...t,
        job: job && { step: job.step, log: job.log.slice(-5), startedAt: job.startedAt },
        canUndo: templates.canUndo(t.id),
      }
    },
  }
}
