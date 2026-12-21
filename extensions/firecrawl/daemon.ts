// firecrawl, daemon half: the agent's web search, one page read as markdown, and a site crawled, through Firecrawl's
// API (api.ts) with the user's key: Firecrawl's in Settings → Models & Providers (its provider, declared here), else
// FIRECRAWL_API_KEY from the login shell. Loaded on request: its tools and guidelines reach the agent once it loads it.
// Each call has a deadline and stops with the user's stop; a failure goes to the console and back to the model as the
// tool's error. Ported from the pi extension firecrawl-search, its limits kept.
import { arr, bool, defineDaemonExtension, defineExtension, defineTool, int, lit, num, obj, opt, section, str, union, type DaemonApi, type Json } from 'superego'
import { abortable, API, capOutput, crawlWebsite, firecrawlClient, type Client, type CrawlStatus } from './api.ts'
import { CRAWL_DESCRIPTION, CRAWL_PARAMS, GUIDELINES, SCRAPE_DESCRIPTION, SCRAPE_PARAMS, SEARCH_DESCRIPTION, SEARCH_PARAMS } from './prompt.ts'
import { about, KEY_ENV, PROVIDER, TOOLS, type CrawlDetails, type ScrapeDetails, type SearchDetails, type SearchResult } from './shared.ts'

export const NO_KEY = `Firecrawl needs an API key: add Firecrawl's in Settings → Models & Providers (from firecrawl.dev/app/api-keys), or set ${KEY_ENV} in your login shell.`

/** `base`: where Firecrawl's API is (a test's server); `pollMs`: how often a crawl is asked how it stands. */
export type FirecrawlOptions = { base?: string; pollMs?: number }

const stringify = (value: unknown) => JSON.stringify(value, null, 2)
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function firecrawlExtension(options: FirecrawlOptions = {}) {
  return defineDaemonExtension({
    ...about,
    providers: [{ id: PROVIDER, name: 'Firecrawl', url: 'https://www.firecrawl.dev/app/api-keys', env: KEY_ENV }],
    setup: (superego) => setup(superego, options),
  })
}

export default firecrawlExtension()

function setup(superego: DaemonApi, options: FirecrawlOptions) {
  /** A client with the user's key, or why there's none: both places to add one, and a login shell that couldn't be read. */
  async function client(): Promise<Client> {
    const key = await superego.providerKey(PROVIDER)
    if (key) return firecrawlClient(key, options.base ?? API)
    const login = await superego.loginEnv()
    if ('error' in login) throw new Error(`${NO_KEY} (Your login shell couldn't be read: ${login.error}.)`)
    throw new Error(NO_KEY)
  }

  /**
   * One call: a client, `work` within `seconds` and the user's stop, its output capped. Failing, said to the console and
   * thrown for the model as `Firecrawl <operation> failed: …`.
   */
  async function run<D extends object>(
    operation: string, seconds: number, stop: AbortSignal | undefined, file: string,
    work: (client: Client, signal: AbortSignal) => Promise<{ output: string; details: D }>,
  ) {
    const deadline = AbortSignal.timeout(seconds * 1000)
    const signal = stop ? AbortSignal.any([stop, deadline]) : deadline
    try {
      const { output, details } = await abortable((async () => work(await client(), signal))(), signal)
      const capped = await capOutput(output, file)
      return { output: [{ type: 'text' as const, text: capped.text }], details: { ...details, ...(capped.saved ? { saved: capped.saved } : {}) } as Json }
    } catch (cause) {
      const why = deadline.aborted && !stop?.aborted ? `timed out after ${seconds}s` : stop?.aborted ? 'stopped' : messageOf(cause)
      console.error(`firecrawl: ${operation} failed: ${why}`)
      throw new Error(`Firecrawl ${operation} failed: ${why}`, { cause })
    }
  }

  const search = defineTool({
    name: TOOLS.search,
    description: SEARCH_DESCRIPTION,
    parameters: obj({
      query: str({ minLength: 1, description: SEARCH_PARAMS.query }),
      limit: opt(int({ minimum: 1, maximum: 20, description: SEARCH_PARAMS.limit })),
      source: opt(union([lit('web'), lit('news'), lit('images')], { description: SEARCH_PARAMS.source })),
      scrapeResults: opt(bool({ description: SEARCH_PARAMS.scrapeResults })),
    }),
    execute: ({ query, limit, source, scrapeResults }, api, context) => run('search', 35, context?.abortSignal, 'search.json', async (firecrawl, signal) => {
      const where = source ?? 'web'
      api.output(`Searching Firecrawl for: ${query}\n`)
      const data = await firecrawl.search({
        query, limit: limit ?? 5, sources: [where], timeout: 30_000,
        ...(scrapeResults ? { scrapeOptions: { formats: ['markdown'], timeout: 30_000 } } : {}),
      }, signal)
      const results: SearchResult[] = (data[where] ?? []).flatMap((item) => {
        const url = typeof item.url === 'string' ? item.url : typeof item.imageUrl === 'string' ? item.imageUrl : undefined
        if (!url) return []
        const title = typeof item.title === 'string' ? item.title : undefined
        const description = typeof item.description === 'string' ? item.description : typeof item.snippet === 'string' ? item.snippet : undefined
        return [{ url, ...(title ? { title } : {}), ...(description ? { description: description.slice(0, 300) } : {}) }]
      })
      // Firecrawl's `additionalResults` repeats the results' pages as summaries, each twice: left out, the model reads the results.
      const { additionalResults: _, ...rest } = data as typeof data & { additionalResults?: unknown }
      return { output: stringify(rest), details: { query, source: where, results } satisfies SearchDetails }
    }),
  })

  const scrape = defineTool({
    name: TOOLS.scrape,
    description: SCRAPE_DESCRIPTION,
    parameters: obj({
      url: str({ minLength: 1, description: SCRAPE_PARAMS.url }),
      onlyMainContent: opt(bool({ description: SCRAPE_PARAMS.onlyMainContent })),
      waitFor: opt(num({ minimum: 0, maximum: 60_000, description: SCRAPE_PARAMS.waitFor })),
      timeout: opt(num({ minimum: 1, maximum: 120_000, description: SCRAPE_PARAMS.timeout })),
      includeMetadata: opt(bool({ description: SCRAPE_PARAMS.includeMetadata })),
    }),
    execute: ({ url, onlyMainContent, waitFor, timeout, includeMetadata }, api, context) => run('scrape', ((timeout ?? 30_000) + 5_000) / 1000, context?.abortSignal, 'scrape.md', async (firecrawl, signal) => {
      api.output(`Scraping page with Firecrawl: ${url}\n`)
      const page = await firecrawl.scrape({
        url, formats: ['markdown'], onlyMainContent: onlyMainContent ?? true, timeout: timeout ?? 30_000,
        ...(waitFor !== undefined ? { waitFor } : {}),
      }, signal)
      const markdown = page.markdown?.trim() || 'No markdown content returned.'
      const metadata = includeMetadata && page.metadata ? `\n\nMetadata:\n${stringify(page.metadata)}` : ''
      const title = typeof page.metadata?.title === 'string' ? page.metadata.title : undefined
      return {
        output: `${markdown}${metadata}`,
        details: { url, ...(title ? { title } : {}), bytes: Buffer.byteLength(page.markdown ?? '') } satisfies ScrapeDetails,
      }
    }),
  })

  const crawl = defineTool({
    name: TOOLS.crawl,
    description: CRAWL_DESCRIPTION,
    parameters: obj({
      url: str({ minLength: 1, description: CRAWL_PARAMS.url }),
      limit: opt(int({ minimum: 1, maximum: 100, description: CRAWL_PARAMS.limit })),
      maxDiscoveryDepth: opt(int({ minimum: 0, description: CRAWL_PARAMS.maxDiscoveryDepth })),
      includePaths: opt(arr(str(), { description: CRAWL_PARAMS.includePaths })),
      excludePaths: opt(arr(str(), { description: CRAWL_PARAMS.excludePaths })),
      crawlEntireDomain: opt(bool({ description: CRAWL_PARAMS.crawlEntireDomain })),
      allowSubdomains: opt(bool({ description: CRAWL_PARAMS.allowSubdomains })),
      sitemap: opt(union([lit('include'), lit('skip'), lit('only')], { description: CRAWL_PARAMS.sitemap })),
      onlyMainContent: opt(bool({ description: CRAWL_PARAMS.onlyMainContent })),
      timeout: opt(num({ minimum: 1, maximum: 600, description: CRAWL_PARAMS.timeout })),
    }),
    execute: (args, api, context) => run('crawl', (args.timeout ?? 120) + 5, context?.abortSignal, 'crawl.json', async (firecrawl, signal) => {
      const { url, limit, timeout: _timeout, onlyMainContent, ...rest } = args
      api.output(`Crawling up to ${limit ?? 20} pages from: ${url}\n`)
      let said = ''
      const progress = ({ completed, total }: CrawlStatus) => {
        const now = `${completed ?? 0} of ${total ?? '?'} pages`
        if (now !== said) api.output(`${(said = now)}\n`)
      }
      const result = await crawlWebsite(firecrawl, {
        url, limit: limit ?? 20, ...rest, scrapeOptions: { formats: ['markdown'], onlyMainContent: onlyMainContent ?? true },
      }, signal, { progress, ...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}) })
      const pages = result.data.map((page) => page.metadata?.sourceURL ?? page.metadata?.url).filter((u): u is string => typeof u === 'string')
      return {
        output: stringify(result),
        details: { url, status: result.status, pages, ...(result.creditsUsed !== undefined ? { creditsUsed: result.creditsUsed } : {}) } satisfies CrawlDetails,
      }
    }),
  })

  superego.agent(defineExtension({
    name: 'firecrawl',
    tools: [search, scrape, crawl],
    sections: [section('firecrawl', () => GUIDELINES)],
  }))
}
