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
| `vault` | An Obsidian vault: the vault pane (the notes of the vault set in Settings → Obsidian vault, and one of them), note and graph panes, and tools to search notes and find backlinks. |
| `gunk` | A self-hosted [Gunk](https://gunk.work) server: tools to publish, edit, share and watch items, and the `gunk` pane to browse them. Set the server and token in Settings → Gunk. |

| Profile | What it is |
| --- | --- |
| `default` | The everyday agent, with the Sentry and Paraframe MCP servers. |
| `lead` | Superego's own Lead (`app:lead`: lanes, the board, merging) with a line of mine and Sentry. |
| `biz` | `default` plus Help Scout, 10er (`tenner`), Funnymost, and Sentry MCP servers. |
| `email` | An email assistant: its threads open on the Email pane. |
| `obsidian` | Works in an Obsidian vault: its threads open on the vault pane; one not started in a vault starts in the one set. |

## Install

```sh
superego profile install git:github.com/mikker/superego-profiles
```

Each `profiles/<name>/` is a user profile, and each `extensions/<name>/` an installed extension. `superego profile types --user` links its `node_modules` to this
machine's Superego types.

An extension's tests run in its folder: `cd extensions/tickets && superego extension test`.
