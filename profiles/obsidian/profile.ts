// The obsidian profile: an agent for an Obsidian vault. The vault's tools, its Vault space in the rail and its note and
// graph panes are the installed vault extension (../../extensions/vault); a thread started from its space, or as
// obsidian, runs this profile, and one not started in a vault starts in the one set in Settings → Obsidian vault.
import { defineProfile } from 'superego'

export default defineProfile({
  // Its extension's tools from the first turn, not loaded on request.
  load: ['vault'],
  description: 'Work in an Obsidian vault: find, read, file and link notes',
  prompt: [
    'You work in an Obsidian vault: a folder of Markdown notes linked with [[wikilinks]], not a codebase.',
    'Find notes with search_notes and backlinks before reading files one by one; read and edit notes with the file tools.',
    'Keep the author\'s wording, frontmatter, [[links]] and ![[embeds]] intact. Do not rename or move notes unless asked.',
    'When the user would understand something better by looking, open a pane: the graph to show how notes connect, a note to show it rendered.',
  ].join('\n'),
})
