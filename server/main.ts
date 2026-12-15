import { anthropicAI } from './ai.ts'
import { createApp } from './app.ts'
import { config } from './config.ts'

const ai = process.env.ANTHROPIC_API_KEY ? anthropicAI() : undefined
if (!ai) console.warn('No ANTHROPIC_API_KEY: existing lists work, but nothing new can be generated.')

createApp(ai).listen(config.port, config.host, (error) => {
  if (error) throw error
  console.log(`Tier list maker on http://${config.host}:${config.port}`)
})
