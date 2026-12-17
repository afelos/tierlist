import type { Message, Tier } from '../../shared/types.ts'

export type { Message, Tier }

export type LiteItem = {
  id: string
  name: string
  groups: string[]
  /** The item's own page on the source wiki, if the AI found one. */
  page?: string
  /** Title of the item's own English Wikipedia article. */
  wiki?: string
  /** The chosen picture's address on the web. */
  src?: string
  /** Key of our saved copy of the picture (IndexedDB). Without one, src is shown directly. */
  pic?: string
  /** Other pictures to try, best first. */
  alts: string[]
  rejected: string[]
  /** Kept for picture search: a picture URL the AI saw on a page. */
  hint?: string
  /** The picture beside the item on the catalog page it was picked from. */
  seen?: string
  checked?: boolean
}

export type PlanGroup = { id: string; label: string; included: boolean; note: string; sources: string[] }

export type Plan = {
  title: string
  understanding: string
  /** Home page of the topic's main fan wiki, where pictures are searched by name. */
  fan_wiki?: string
  /** Other fan wikis about the topic, searched too in case the main one turns the app away. */
  more_wikis?: string[]
  groups: PlanGroup[]
  questions: { id: string; question: string; options: string[]; recommended: string }[]
  estimated_items: number
  /** What the items are ("video game", "film"), to find their Wikipedia articles by name. */
  item_kind?: string
  /** The Wikipedia language most likely to have the items when it isn't English. */
  wiki_language?: string
  /** Tier rows the person asked for in the request, if not the usual ones. */
  tiers?: string[]
  /** Tier names from the topic's own world ("Radiant", "Ascended"…), offered beside the usual S to F. */
  tier_theme?: { name: string; tiers: string[] }
}

export type Confirmation = { included: string[]; answers: Record<string, string>; note: string }

export type Status = 'planning' | 'confirm' | 'building' | 'ready' | 'error'

export type Snapshot = Pick<LiteList, 'title' | 'groups' | 'items' | 'tiers' | 'slideSize'> & { at: number }

export type LiteList = {
  id: string
  prompt: string
  title: string
  status: Status
  error?: string
  plan?: Plan
  confirmation?: Confirmation
  groups: string[]
  items: LiteItem[]
  tiers: Tier[]
  slideSize: number
  messages: Message[]
  nextItem: number
  /** Build steps already finished, so an interrupted build continues where it stopped. */
  done: string[]
  /** What the AI said about the finished list. */
  note?: string
  history: Snapshot[]
  /** How making the list went: AI requests and tokens used, and how long it took. */
  stats?: {
    requests: number
    tokens: number
    seconds: number
    /** "Fix it" use, kept apart from making the list. Lists fixed before this was added have it in the totals above. */
    fixes?: { count: number; requests: number; tokens: number }
    /** Seconds each stage took: understanding the request, choosing the items, pictures, checking them. */
    phases?: Partial<Record<'plan' | 'list' | 'pictures' | 'check', number>>
  }
  /** The list is ready to rank, but its pictures are still being found. */
  picturesPending?: boolean
  /** Set when the list came from someone else's share link. */
  from?: string
  createdAt: number
  updatedAt: number
}
