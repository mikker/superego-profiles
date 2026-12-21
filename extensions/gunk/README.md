# Gunk extension for Superego

Installed extension connecting Superego threads to a self-hosted [Gunk](https://gunk.work) server. It's the only
place that knows both: Gunk knows nothing of threads or projects, and Superego nothing of items.

## Setup

In **Settings → Gunk**:
- **Server URL**: defaults to `https://gunk.work`
- **API token**: a `gk_…` bearer token with `rw` or `admin` scope (stored in Superego's secret store)

## References

A thread refers to an item by `{ server, item }`: the configured server's key (a digest of its origin, never its URL)
and the item's canonical ID, with a short opaque alias, `g_…`, that mentions (`@gunk:g_…`), pane params and the tools
use. No URL, share token or capability goes into thread state, transcripts or what the agent is told; the pane gets a
fresh capability each time it opens one.

- **Close** the pane: the reference stays. **Forget** (the pane, or the browser's row) drops the reference, its
  watches and bindings, never the item.
- A reference that can't open says why: on another server than this machine's, offline, no access, or gone (deleted,
  expired, or not shared with this token: Gunk doesn't tell those apart). Nothing is made in its place.
- **Pin to project** keeps one reference in the project's `gunkPin` setting (server key and item ID only). Other
  threads in the project offer it; each machine opens it with its own server and token, so it's discovery, not access.
  Unpinning deletes nothing.
- A fork's copied transcript still names its items (this daemon keeps an alias index); it takes no watches, bindings
  or reviews.

## Watches and bindings

- **Watches** (`gunk_watch`, the pane's Watch) wake or notify the thread on changes. They're bound to this daemon, the
  thread and the item, kept in the thread's state, resumed after a restart here only, and re-read after a reconnect
  (the server's `hello` revision past the last seen).
- **Bindings** are the user's: in the Data tab, **Take new entries here** on a path such as `/requests`. Each new entry
  (an object key, or an array element with an `id`) comes up once for review, with a notice and in the pane; nothing
  reaches the agent until **Send to thread**, which claims it (two clicks send once) and checks Gunk again first: still
  accessible, still there, and for anyone but a Gunk account (a guest, or a writer no op named) sharing still `write`
  at the access version it came in under, so a revoked or rotated link blocks it. It's passed on as quoted data from
  an unverified editor. Deduplicated by binding and entry ID (seen IDs are those still at the path, never capped);
  ordinary edits, replays and the agent's own writes start no turn. A read that can't reach Gunk is said once and
  retried, backing off to a minute. A binding stops on unbind, revoked access, deletion, a server change, the thread
  archived or the extension switched off, and never resumes on its own; what waited for review is then blocked. A
  handoff takes bindings and watches to the successor.
- **Ask about this** (the pane header) puts `@gunk:g_…` in the composer, with the Data tab's path or the Doc tab's
  selection.

## Features

- **Agent tools**: `gunk_create`, `gunk_push`, `gunk_get`, `gunk_text_replace`, `gunk_data_patch`, `gunk_share`, `gunk_watch`, `gunk_unwatch`, `gunk_open_pane`
- **Share links stay in the window**: `gunk.share` and `gunk.shareCanvas`, which answer links and capabilities, are
  the window's actions only, never a thread's shell's (`superego do`).
- **`gunk` pane**: an item browser (this thread's references, the project's pin, the server's items); an item's
  **App / Doc / Data / History** tabs, sharing, watch, pin and bindings
- **Thread awareness**: `@gunk:` mentions, the pane's Add to message, a header chip, a pane suggestion, and links to
  your Gunk server opened in the pane

## Tests

```sh
cd ~/.superego/sources/github.com/mikker/superego-profiles/extensions/gunk
superego extension test "$PWD"
```

`gunk.live.test.ts` runs the same flows against real servers (an isolated `wrangler dev` of a Gunk checkout, never
yours) when `GUNK_LIVE_A`, `GUNK_LIVE_A_TOKEN`, `GUNK_LIVE_A_OTHER` (another user's token), `GUNK_LIVE_B` and
`GUNK_LIVE_B_TOKEN` are set; it's skipped otherwise.
