# superego-extensions

Mikkel's [Superego](https://github.com/githubnext/superego) extensions. Follow each link for setup and usage.

| Extension | What it does |
| --- | --- |
| [cloud-machines](extensions/cloud-machines/README.md#setup) | Starts a Cubicle VM for a thread or keeps it as a machine. Requires a Cubicle API key and a registered SSH key. |
| [email](extensions/email/README.md#set-up) | Adds a Fastmail pane and tools to read, triage and send mail. Set the token in Settings → Email. |
| [firecrawl](extensions/firecrawl/README.md#setup) | Searches the web, reads pages as Markdown and crawls sites. Set the key in Settings → Models & Providers or `FIRECRAWL_API_KEY`. |
| [gunk](extensions/gunk/README.md#setup) | Browses, publishes, edits, shares and watches Gunk items. Set the server and token in Settings → Gunk. |
| [image-compression](extensions/image-compression/README.md) | Sends smaller images to the model while keeping originals in the thread. Off by default; enable in Settings → Image compression. |
| [run](extensions/run/README.md#config) | Starts or restarts the dev command in `.superego/run.json` with ⌃R. Requires the bundled Processes extension. |
| [tickets](extensions/tickets/README.md) | Adds a read-only pane, mentions and search tools for tk tickets in `.tickets/`. |

## Install

```sh
superego profile install git:github.com/mikker/superego-extensions
```

Superego uses `profile install` for sources that provide only extensions, too. This installs all seven extensions
without adding profiles. Choose which to use in Settings → Extensions & MCP.

## Migrating from superego-profiles

The `default`, `lead`, `biz` and `email` profiles moved to my dotfiles. Before updating or removing the old source,
copy any profiles you want to keep from its `profiles/` directory into `~/.superego/profiles/`.
Use `superego profile sources` to identify the old source, then `superego profile remove <source>` before installing
the renamed source above. Removing a Git source deletes its local clone.

## Tests

Run `superego extension test` in an extension's directory, for example `extensions/tickets`.
