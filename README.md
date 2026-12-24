# superego-profiles

Mikkel's [Superego](https://github.com/githubnext/superego) profiles.

Profiles are roles: a prompt, a model, MCP servers. Tools are extensions, installed for every thread whatever its
profile (`extensions/<name>/`, each a `daemon.ts` and/or `ui.tsx`), loaded by an agent when the work calls for them,
and switched on or off in Settings → Extensions.

| Extension | What it is |
| --- | --- |
| `run` | A folder's dev command (`.superego/run.json`), as a process of Superego's bundled Processes (⌃R). |
| `tickets` | The `tickets` pane for a folder's tk tickets. |
| `image-compression` | Compresses images. |
| `email` | Your Fastmail: the Email pane (Snailblaze's triage and rendering) and tools to read, triage and write email. Set the token in Settings → Email. |
| `firecrawl` | Web search, a page as Markdown and a site crawled, through [Firecrawl](https://firecrawl.dev). Its key in Settings → Models & Providers, or `FIRECRAWL_API_KEY`. |
| `cloud-machines` | Cloud VMs ([Cubicle](https://cubicle.sh)): one for a single thread, made where you start it, or kept as a machine like any; prepared by a project's `.agents/setup`, asleep when idle, its work brought home before it goes. Its key in Settings → Extensions & MCP. |
| `gunk` | A self-hosted [Gunk](https://gunk.work) server: tools to publish, edit, share and watch items, and the `gunk` pane to browse them. Set the server and token in Settings → Gunk. |

| Profile | What it is |
| --- | --- |
| `default` | The everyday agent, with the Sentry, Paraframe and Stripe MCP servers. |
| `lead` | Superego's own Lead (`app:lead`), with the Sentry and Stripe MCP servers. |
| `biz` | `default` plus Help Scout, 10er (`tenner`), Funnymost, and Sentry MCP servers. |
| `email` | An email assistant: its threads open on the Email pane. |

## Install

```sh
superego profile install git:github.com/mikker/superego-profiles
```

Each `profiles/<name>/` is a user profile, and each `extensions/<name>/` an installed extension. `superego profile types --user` links its `node_modules` to this
machine's Superego types.

An extension's tests run in its folder: `cd extensions/tickets && superego extension test`.
