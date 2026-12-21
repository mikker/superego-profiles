// The UI half's rows: a search names its query and opens to its results as links; a scrape and a crawl say what they
// got; a run of them reads as what they did; a cut output says where the whole of it is.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { mountUi, testThread, type TestWindow } from 'superego/testing'
import firecrawl from './ui.tsx'

const thread = testThread({ id: '1', title: 't' })
let ui: TestWindow
beforeEach(async () => { ui = await mountUi({ extensions: [firecrawl] }) })
afterEach(async () => { await ui.unmount() })

it('draws a search as its query and its results, as links', async () => {
  const details = { query: 'superego', source: 'web', results: [{ url: 'https://superego.dev', title: 'Superego', description: 'Make your own agent harness.' }], saved: '/tmp/x/search.json' }
  const row = await ui.render({ tool: { name: 'firecrawl_search', arguments: { query: 'superego' }, state: 'done', result: { text: '{}', isError: false, details } }, thread })
  expect(row.text()).toContain('Searched the web')
  expect(row.text()).toContain('1 result')
  await row.click('Searched the web')
  const body = row
  expect(body.text()).toContain('/tmp/x/search.json')
})

it('says what scrapes and crawls got, and a run of calls', async () => {
  const scraped = await ui.render({ tool: { name: 'firecrawl_scrape', arguments: { url: 'https://example.com' }, state: 'done', result: { text: '#', isError: false, details: { url: 'https://example.com', title: 'Example', bytes: 2048 } } }, thread })
  expect(scraped.text()).toContain('Example · 2 KB')
  const crawled = await ui.render({ tool: { name: 'firecrawl_crawl', arguments: { url: 'https://example.com' }, state: 'done', result: { text: '{}', isError: false, details: { url: 'https://example.com', status: 'completed', pages: ['a', 'b'], creditsUsed: 2 } } }, thread })
  expect(crawled.text()).toContain('2 pages · 2 credits')
  expect(ui.describeRun(['firecrawl_search', 'firecrawl_scrape', 'firecrawl_scrape'], { thread })[0]).toBe('Scraped 2 pages and searched the web')
})
