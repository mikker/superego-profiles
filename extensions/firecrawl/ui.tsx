// firecrawl, UI half: its tools' rows. A search: the query, how many results, opening to them as links with a line of
// each; a scrape: the page and its size; a crawl: the site and how many pages, opening to their addresses. Where the
// model's output was cut, the row says where the whole of it was saved.
import { defineUiExtension, FileTextIcon, GlobeIcon, MagnifyingGlassIcon, type ToolRowCall } from 'superego/ui'
import { about, TOOLS, type CrawlDetails, type Saved, type ScrapeDetails, type SearchDetails } from './shared.ts'

const detailsOf = <T,>(call: ToolRowCall) => call.result?.isError ? undefined : call.result?.details as T | undefined
const arg = (call: ToolRowCall, name: string) => typeof call.call.arguments[name] === 'string' ? call.call.arguments[name] as string : undefined
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const kb = (bytes: number) => bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`

function SavedNote({ details }: { details: Saved }) {
  return details.saved ? <p className="firecrawl-row__saved">Cut for the agent; the whole output is in <code className="superego-selectable">{details.saved}</code></p> : null
}

function Links({ items, details }: { items: { url: string; title?: string; description?: string }[]; details: Saved }) {
  return (
    <div className="firecrawl-row">
      <ul className="firecrawl-row__list">
        {items.map((item, i) => (
          <li key={`${i}-${item.url}`} className="firecrawl-row__item">
            <a href={item.url} target="_blank" rel="noreferrer" className="firecrawl-row__link">{item.title || item.url}</a>
            {item.title && <span className="firecrawl-row__url">{item.url}</span>}
            {item.description && <span className="firecrawl-row__description superego-selectable">{item.description}</span>}
          </li>
        ))}
      </ul>
      <SavedNote details={details} />
    </div>
  )
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.style(STYLES)
    superego.tool(TOOLS.search, {
      icon: MagnifyingGlassIcon, verbs: ['Searched the web', 'Searching the web', 'Web search failed'],
      subject: (call) => arg(call, 'query') ?? null,
      meta: (call) => { const d = detailsOf<SearchDetails>(call); return d ? plural(d.results.length, 'result') : undefined },
      body: (call) => { const d = detailsOf<SearchDetails>(call); return d?.results.length ? <Links items={d.results} details={d} /> : undefined },
      phrase: (n) => n === 1 ? 'searched the web' : `searched the web ${n} times`,
    })
    superego.tool(TOOLS.scrape, {
      icon: FileTextIcon, verbs: ['Scraped', 'Scraping', 'Scrape failed'],
      subject: (call) => arg(call, 'url') ?? null,
      meta: (call) => { const d = detailsOf<ScrapeDetails>(call); return d ? [d.title, kb(d.bytes)].filter(Boolean).join(' · ') : undefined },
      phrase: (n) => n === 1 ? 'scraped a page' : `scraped ${n} pages`,
      weight: 1,
    })
    superego.tool(TOOLS.crawl, {
      icon: GlobeIcon, verbs: ['Crawled', 'Crawling', 'Crawl failed'],
      subject: (call) => arg(call, 'url') ?? null,
      meta: (call) => { const d = detailsOf<CrawlDetails>(call); return d ? [plural(d.pages.length, 'page'), d.creditsUsed !== undefined ? plural(d.creditsUsed, 'credit') : ''].filter(Boolean).join(' · ') : undefined },
      body: (call) => { const d = detailsOf<CrawlDetails>(call); return d?.pages.length ? <Links items={d.pages.map((url) => ({ url }))} details={d} /> : undefined },
      phrase: (n) => n === 1 ? 'crawled a site' : `crawled ${n} sites`,
    })
  },
})

const STYLES = `
/* Firecrawl's rows opened: a compact list of links, each with its address and a line of what it is, in muted text. */
.firecrawl-row { display: flex; flex-direction: column; gap: var(--superego-space-2); padding: 2px 0 4px; min-width: 0; }
.firecrawl-row__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.firecrawl-row__item { display: flex; flex-direction: column; min-width: 0; }
.firecrawl-row__link { color: var(--superego-accent); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.firecrawl-row__link:hover { text-decoration: underline; }
.firecrawl-row__url { font-family: var(--superego-mono); font-size: var(--superego-text-xs); color: var(--superego-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.firecrawl-row__description { font-size: var(--superego-text-sm); color: var(--superego-muted); line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.firecrawl-row__saved { margin: 0; font-size: var(--superego-text-sm); color: var(--superego-muted); }
`
