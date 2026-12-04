// What vault is, for both halves (spread into each), and the shapes they share.
export const about = {
  name: 'vault', version: '1.3.0', api: '^5.23', title: 'Vault',
  description: 'An Obsidian vault: search notes, find backlinks, and vault, note and graph panes.',
  panes: {
    vault: "the vault set in Settings: its notes, newest first, and one of them. Params: { path?: \"path/of/note.md\" }.",
    graph: 'the vault as a graph of notes and their [[links]], coloured by top folder. Params: { focus?: "path/of/note.md" } centres it on a note.',
    note: 'a note rendered, its [[links]] clickable, with its backlinks. Params: { path: "path/of/note.md" }.',
  },
}

/** A note as a mention, `@note:<path in the vault>`: the agent's told which, and where to read it. */
export const MENTION = 'note'
/** `vault.notes`, `{ thread?, query, limit? }`: the notes whose title or path has every word of `query`, best first. */
export const FIND = 'vault.notes'

/** The machine setting holding the vault's folder: one vault, used where a thread's own folder isn't one. */
export const SETTING = 'vault.path'
/** The live value of the configured vault's notes (`VaultList`), kept current as files change. */
export const LIST = 'vault.list'
/** The pane showing the configured vault: its notes, and one of them. Params: { path?: "path/of/note.md" }. */
export const PANE = 'vault'
/** The profile this is: whose threads open on the vault pane, and whose threads its links and note pane are for. */
export const PROFILE = 'obsidian'

/** A note as the list shows it. `at`: modified, in ms since the epoch. */
export type NoteEntry = { path: string; title: string; folder: string; at: number }

/**
 * `vault.list`: the configured vault and its notes, newest first. `root` null: none set. `problem`: it can't be read
 * (gone, not a folder). `warning`: it reads, but doesn't look like an Obsidian vault (no `.obsidian/`).
 */
export type VaultList = { root: string | null; problem?: string; warning?: string; notes: NoteEntry[] }

/** `vault.graph`: every note, and a link from one to another wherever it [[links]] or ![[embeds]] it. */
export type Graph = { nodes: { id: string; title: string; folder: string }[]; edges: { from: string; to: string }[] }

/**
 * `vault.note`: a note the vault's rules find, what links to it, and the line of the heading or block asked for.
 * `root`: the vault it's in, so a view can tell whether a thread's folder reaches it.
 */
export type NoteInfo = { path: string; title: string; content: string; backlinks: { path: string; title: string }[]; line?: number; root: string }
