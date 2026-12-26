# superego-extensions

Mikkel's [Superego](https://github.com/githubnext/superego) extensions. Follow each link for setup and usage.

| Extension | What it does |
| --- | --- |
| [cloud-machines](extensions/cloud-machines/README.md#setup) | Starts a VM for one thread or keeps it for reuse. Currently supports only Cubicle. Requires an API key and a registered SSH key. |
| [email](extensions/email/README.md#set-up) | Read, triage and send mail over JMAP. Defaults to Fastmail. Set the token and server in Settings → Email. |
| [firecrawl](extensions/firecrawl/README.md#setup) | Searches the web, reads pages as Markdown and crawls sites. Set the key in Settings → Models & Providers or `FIRECRAWL_API_KEY`. |
| [gunk](extensions/gunk/README.md#setup) | Browses, publishes, edits, shares and watches Gunk items. Set the server and token in Settings → Gunk. |
| [image-compression](extensions/image-compression/README.md) | Sends smaller images to the model while keeping originals in the thread. Off by default; enable in Settings → Image compression. |
| [run](extensions/run/README.md#config) | Starts or restarts the dev command in `.superego/run.json` with ⌃R. Requires the bundled Processes extension. |
| [tickets](extensions/tickets/README.md) | Adds a read-only pane, mentions and search tools for tk tickets in `.tickets/`. |

## Install

```sh
superego profile install git:github.com/mikker/superego-extensions
```

Superego requires a `profiles/` directory even for extension-only sources. The `.gitkeep` file preserves that
otherwise empty directory in Git. This installs all seven extensions and no profiles. Choose which extensions to
use in Settings → Extensions & MCP.

## Migrating from superego-profiles

The `default`, `lead`, `biz` and `email` profiles moved to my dotfiles.

1. **Before any updates**, use `superego profile sources` to locate the old source. Copy the profiles you want
   to keep from its `profiles/` directory into `~/.superego/profiles/`.
2. Install the new source with the command above. Check that your extensions and profiles work in a new thread.
3. Existing threads backed by a folder may still refer to old paths. Keep the old source until those threads are
   finished, then run `superego profile remove <old-source>`. Removing a Git source deletes its local clone.

## Tests

Run `superego extension test` in an extension's directory, for example `extensions/tickets`.
