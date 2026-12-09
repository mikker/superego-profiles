# Gunk extension for Superego

Installed extension connecting Superego threads to a self-hosted [Gunk](https://gunk.work) server.

## Setup

In **Settings → Gunk**:
- **Server URL**: defaults to `https://gunk.work`
- **API token**: a `gk_…` bearer token with `rw` or `admin` scope (stored in Superego's secret store)

## Features

- **Agent tools**: `gunk_create`, `gunk_push`, `gunk_get`, `gunk_text_replace`, `gunk_data_patch`, `gunk_share`, `gunk_watch`, `gunk_unwatch`, `gunk_open_pane`
- **Live `_ws` watcher**: daemon holds a WebSocket per watched item, re-mints capabilities on reconnect/fencing, filters by JSON pointer (e.g. `/submitted`), wakes the thread with a prompt-injection-safe notice, and cleans up on thread archive
- **`gunk` pane**:
  - Opens as a searchable **item browser** when opened from the pane menu with no item
  - **App / Doc / Data / History** tabs: live sandboxed `/c/<cap>/` iframe, rendered Markdown body, live JSON inspector, and snapshot history with one-click Restore
  - **Share & watch controls**: toggle `Private` / `Read` / `Write`, copy view/edit links, toggle live watch, refresh, or open in browser
- **Thread awareness**: `@gunk:` composer mentions, pane `@` mention button, `header.chips` pill with quick-open & stop-watches menu, `paneSuggestion`, and URL claiming for links to your Gunk server

## Tests

```sh
cd ~/.superego/sources/github.com/mikker/superego-profiles/extensions/gunk
superego extension test
```
