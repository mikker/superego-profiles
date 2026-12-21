# Firecrawl extension for Superego

Web search, one page read as Markdown, and a site crawled, through [Firecrawl](https://firecrawl.dev)'s API. Ported
from the pi extension `firecrawl-search`, its limits kept.

## Setup

A Firecrawl API key: add it under Firecrawl in **Settings → Models & Providers** (from
[firecrawl.dev/app/api-keys](https://www.firecrawl.dev/app/api-keys)), or set `FIRECRAWL_API_KEY` in your login shell.

## Features

- **Loaded on request**: the agent sees one line under `extensions_to_load`; its tools and guidelines arrive with
  `load_extension firecrawl`.
- **`firecrawl_search`**: web, news or image results (5 by default, up to 20), optionally with each result's Markdown.
- **`firecrawl_scrape`**: one URL as Markdown (main content only by default, 30s timeout), metadata on request.
- **`firecrawl_crawl`**: several pages of a site (20 by default, never more than 100; include/exclude paths, depth,
  sitemap; 120s by default, up to 600s). Cancelled at Firecrawl unless it completes: a stop or timeout spends no more.
- Output over 50 KB or 2000 lines is cut for the model, the whole saved to a temporary file whose path it's given.
- Failures go to the console and back to the agent as the tool's error; the key is never logged.
- Rows for its calls: a search opens to its results as links, a crawl to its pages.

## Tests

Against a stand-in for Firecrawl's API on localhost (`fake-firecrawl.ts`): no credits spent.

```sh
cd extensions/firecrawl
superego extension test
```
