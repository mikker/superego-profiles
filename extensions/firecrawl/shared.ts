// What both halves agree on: what it is, its tools' names, and what each call keeps for its row (details): a summary,
// never the pages themselves (those are the model's output, or the file it was saved to).
import type { ExtensionAbout } from 'superego'

export const about = {
  name: 'firecrawl', version: '1.0.0', api: '^5.75', title: 'Firecrawl', group: 'agent',
  description: 'Web search, a page read as Markdown and a site crawled, through Firecrawl (your Firecrawl API key).',
} satisfies ExtensionAbout

/** Named after the extension, as the house's are (`browser_*`, `canvas_*`), and apart from providers' own `web_search`. */
export const TOOLS = { search: 'firecrawl_search', scrape: 'firecrawl_scrape', crawl: 'firecrawl_crawl' } as const

/** Its key's provider, in Settings → Models & Providers, and the variable looked for in the login shell. */
export const PROVIDER = 'firecrawl'
export const KEY_ENV = 'FIRECRAWL_API_KEY'

/** Where the whole output went when what the model got was cut. */
export type Saved = { saved?: string }
export type SearchResult = { url: string; title?: string; description?: string }
export type SearchDetails = Saved & { query: string; source: string; results: SearchResult[] }
export type ScrapeDetails = Saved & { url: string; title?: string; bytes: number }
export type CrawlDetails = Saved & { url: string; status: string; pages: string[]; creditsUsed?: number }
