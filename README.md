# superego-profiles

Mikkel's [Superego](https://github.com/mikker/superego) profiles.

Profiles are roles: a prompt, a model, MCP servers. Tools are extensions, installed for every thread whatever its
profile (`extensions/<name>/`, each a `daemon.ts` and/or `ui.tsx`), loaded by an agent when the work calls for them,
and switched on or off in Settings → Extensions.

| Extension | What it is |
| --- | --- |
| `run` | A folder's dev command (`.superego/run.json`), as a process of Superego's bundled Processes (⌃R). |
| `tickets` | The `tickets` pane for a folder's tk tickets. |
| `image-compression` | Compresses images. |
| `email` | Your Fastmail: an Email space in the rail, a mail pane (Snailblaze's triage and rendering) and tools to read, triage and write email. Set the token in Settings → Email. |
| `vault` | An Obsidian vault: note and graph panes, and a Vault space (rail) listing the vault set in Settings → Obsidian vault. |

| Profile | What it is |
| --- | --- |
| `default` | The everyday agent, with the Sentry and Paraframe MCP servers. |
| `lead` | Superego's own Lead (`app:lead`: lanes, the board, merging) with a line of mine and Sentry. |
| `10er` | `default` plus 10er's production admin MCP server. |
| `email` | An email assistant: the Email space's threads run it. |
| `obsidian` | Works in an Obsidian vault: the Vault space's threads run it; one not started in a vault starts in the one set. |

## Install

```sh
superego profile install git:github.com/mikker/superego-profiles
```

Each `profiles/<name>/` is a user profile, and each `extensions/<name>/` an installed extension. `superego profile types --user` links its `node_modules` to this
machine's Superego types.

An extension's tests run in its folder: `cd extensions/tickets && superego extension test`.
