// What the model is told of the tools: their descriptions, parameters and one section of guidelines, as the pi
// extension had them, with the tools' names here.
import { TOOLS } from './shared.ts'

const LIMITS = 'Output is limited to 50KB or 2000 lines; complete truncated output is saved to a temporary file, its path given.'

export const SEARCH_DESCRIPTION = `Search the web with Firecrawl for current information. Returns web, news, or image results as JSON (url, title, description; markdown too with scrapeResults). ${LIMITS}`

export const SEARCH_PARAMS = {
  query: 'The web search query.',
  limit: 'Maximum number of results. Defaults to 5.',
  source: 'Where to search: web (default), news, or images.',
  scrapeResults: 'Whether to include markdown scraped from each result. Defaults to false.',
}

export const SCRAPE_DESCRIPTION = `Fetch one URL as readable markdown with Firecrawl. ${LIMITS}`

export const SCRAPE_PARAMS = {
  url: 'The URL to scrape.',
  onlyMainContent: 'Return only the main page content. Defaults to true.',
  waitFor: 'Milliseconds to wait before capture, useful for JavaScript-heavy pages.',
  timeout: 'Request timeout in milliseconds. Defaults to 30000.',
  includeMetadata: 'Append page metadata to the markdown. Defaults to false.',
}

export const CRAWL_DESCRIPTION = `Crawl multiple pages of a website with Firecrawl and return markdown documents as JSON. Defaults to 20 pages and never accepts a limit above 100. ${LIMITS}`

export const CRAWL_PARAMS = {
  url: 'The starting URL to crawl.',
  limit: 'Maximum pages to crawl. Defaults to 20; maximum 100.',
  maxDiscoveryDepth: 'Maximum link-discovery depth from the starting URL.',
  includePaths: 'URL pathname regex patterns to include.',
  excludePaths: 'URL pathname regex patterns to exclude.',
  crawlEntireDomain: 'Allow sibling and parent paths on the same domain.',
  allowSubdomains: 'Allow crawling subdomains.',
  sitemap: 'Use the sitemap: include (default), skip, or only.',
  onlyMainContent: "Extract only each page's main content. Defaults to true.",
  timeout: 'Maximum crawl wait time in seconds. Defaults to 120.',
}

export const GUIDELINES = [
  `Use ${TOOLS.search} when the user asks for current web information, discovery, or sources beyond the local workspace.`,
  `Use ${TOOLS.scrape} when you need the full readable markdown of one known URL (after a search, say). Prefer it over bash or raw HTTP fetching for web pages: it returns cleaned content.`,
  `Use ${TOOLS.crawl} only when content is needed from multiple related pages on one website, and keep its limit as low as practical: each crawled page costs Firecrawl credits.`,
].map((line) => `- ${line}`).join('\n')
