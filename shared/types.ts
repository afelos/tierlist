export type Tier = { id: string; label: string; color: string }

export type Item = {
  id: string
  name: string
  aka: string[]
  /** The picture that came with each alias, so a wrong merge can be split again. */
  akaSrc?: Record<string, string>
  groups: string[]
  /** Identity used for merging, normally the item's own article URL. */
  key: string
  link?: string
  source?: string
  /** Remote picture; `image` is our downloaded copy of it. */
  src?: string
  image?: string
  alts: string[]
  rejected: string[]
  checked?: boolean
}

export type Plan = {
  title: string
  understanding: string
  groups: { id: string; label: string; included: boolean; note: string }[]
  questions: { id: string; question: string; options: string[]; recommended: string }[]
  estimated_items: number
}

export type Confirmation = { included: string[]; answers: Record<string, string>; note: string }
export type Message = {
  role: 'user' | 'ai'
  text: string
  by?: string
  at: number
  /** What the app actually changed, counted by the app rather than told by the AI. */
  changes?: string
}
export type Status = 'planning' | 'confirm' | 'building' | 'ready' | 'error'

export type Template = {
  id: string
  ownerId: string
  ownerName: string
  prompt: string
  title: string
  status: Status
  error?: string
  plan?: Plan
  confirmation?: Confirmation
  groups: string[]
  items: Item[]
  tiers: Tier[]
  slideSize: number
  messages: Message[]
  nextItem: number
  createdAt: number
  updatedAt: number
}

export type Job = { step: string; log: string[]; startedAt: number }
export type TemplateView = Template & { job?: Job; canUndo: boolean }
export type Summary = Pick<Template, 'id' | 'title' | 'status' | 'ownerName' | 'updatedAt'> & { count: number; covers: string[] }

/** One person's ranking of a template: tier id to ordered item ids. */
export type Board = { rows: Record<string, string[]>; updatedAt: number }

export type Me = {
  id: string
  name: string
  admin: boolean
  aiReady: boolean
  spent: number
  limit: number
}
export type Friend = { id: string; name: string; admin: boolean; revoked: boolean; spent: number; limit: number }

export const DEFAULT_TIERS: Tier[] = [
  { id: 's', label: 'S', color: '#ff6b6b' },
  { id: 'a', label: 'A', color: '#ffa94d' },
  { id: 'b', label: 'B', color: '#ffd93d' },
  { id: 'c', label: 'C', color: '#8ce99a' },
  { id: 'd', label: 'D', color: '#74c0fc' },
  { id: 'f', label: 'F', color: '#b197fc' },
]
