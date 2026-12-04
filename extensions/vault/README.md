# vault

An Obsidian vault in Superego: panes to browse and read it, and tools for the agent to search it. The **obsidian**
profile (`superego -P obsidian`) is its home: each of its threads opens on the vault pane, works in the vault and has
the tools from its first turn. Set the vault in **Settings → Obsidian vault**; a thread of that profile not started in
a vault starts in it.

## Panes

| Pane | Shows |
|---|---|
| `vault` | The vault set in Settings: its notes, newest first, with a filter, and the one picked beside them. The note picked is the pane's params, so it stays with the thread. Pin the thread and maximize the pane (⌘⇧↩) to keep the vault at hand. |
| `note` | A note as Obsidian shows it, live preview to read and edit, with what links to it below. In another profile's thread, a Markdown file is just a file. |
| `graph` | The vault's notes and their `[[links]]`, coloured by top folder. |

In the obsidian profile's threads, `[[wikilinks]]` (in a message, ⌃O, a note) open the note the vault's rules find (a
path, a title anywhere in the vault, an alias) in the note pane, at its heading, and `@note:` offers the vault's notes.

## The agent's tools

`search_notes` (title matches first) and `backlinks` (by path, name and alias). It reads and edits notes with the file
tools, and gets the vault's own `AGENTS.md` on every turn.

## Files

`vault.ts` (the daemon half: the setting, the starting hooks, methods, the live list, tools), `ui/vault.tsx` (the UI
half), `ui/pane.tsx` (the vault pane), `ui/note.tsx`, `ui/graph.tsx`, `shared.ts`. Tests: `superego extension test` in
this folder.
