// vault, UI half: the vault, graph and note panes, and [[wikilinks]] in the obsidian profile's threads opening the note
// the vault finds. It's installed, so what it registers reaches every thread: links and the note pane hold back in other
// profiles' threads.
import { call, defineAction, defineUiExtension, parseWikilink, TreeStructureIcon } from 'superego/ui'
import { about, PANE, type NoteInfo } from '../shared.ts'
import { GraphPane } from './graph.tsx'
import { NotePane, noteMentions, noteTitle, ours, noteName } from './note.tsx'
import { VaultPane } from './pane.tsx'

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane('graph', { title: 'Graph', component: GraphPane, menu: true })
    // Notes named in the thread ([[GitHub]], `Work/GitHub/GitHub.md`) open in the note pane.
    superego.pane('note', { title: noteTitle, component: NotePane, opens: (path) => /\.md$/i.test(path) })
    noteMentions(superego)

    // The vault set in Settings: its notes, and the one picked (the pane's params).
    superego.pane(PANE, {
      title: (pane) => noteName((pane.params as { path?: string } | undefined)?.path) ?? 'Vault',
      icon: TreeStructureIcon, component: VaultPane, menu: true,
    })
    superego.action(defineAction({
      id: 'vault.settings', title: 'Choose the Obsidian vault',
      params: { type: 'object', properties: { machine: { type: 'string' } }, required: ['machine'], additionalProperties: false } as const,
      run: ({ machine }, context) => context.openSettings(machine),
    }))

    // [[wikilinks]], ahead of the core's (which looks for a file of that name): the note the vault finds, in the note
    // pane, at its heading. Why not, if the vault has no such note. Only in obsidian's threads.
    superego.link({
      match: (href, _kind, where) => href.startsWith('wikilink:') && ours(where.thread),
      scheme: 'wikilink',
      async open(href, { machine, thread }) {
        const link = parseWikilink(href)
        if (!machine || !link?.target) return 'not a note'
        if (!thread) return 'Open it from its thread'
        const params = { path: link.target, ...(link.heading ? { heading: link.heading } : {}), ...(link.block ? { block: link.block } : {}) }
        try {
          const found = await call<NoteInfo>(machine, 'vault.note', { thread: thread.id, ...params })
          await superego.dispatch('pane.open', { thread: thread.id, kind: 'note', title: found.title, params: { ...params, path: found.path } }, { machine })
          return undefined
        } catch (error) { return (error as Error).message }
      },
      target: (href) => { const link = parseWikilink(href); return link ? `${link.target}${link.heading ? ` › ${link.heading}` : ''}` : href },
    })
    const css = `
      .vault-graph { flex: 1; display: flex; flex-direction: column; min-height: 0; }
      .vault-graph__canvas { flex: 1; width: 100%; min-height: 0; cursor: grab; touch-action: none; }
      .vault-graph__legend { display: flex; gap: 10px; flex-wrap: wrap; justify-content: flex-end; font-size: 12px; color: var(--superego-muted); }
      .vault-graph__legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
      .vault-note__backlinks { margin-top: 8px; padding-top: 12px; border-top: 1px solid var(--superego-border); display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 13px; }
      .vault-note__backlinks a { color: var(--superego-accent); text-decoration: none; }
      .vault-note__backlinks h3 { width: 100%; margin: 0 0 4px; font-size: 12px; color: var(--superego-muted); font-weight: 600; }
      .vault-note { flex: 1; display: flex; flex-direction: column; min-height: 0; }
      .vault-note__bar { display: flex; align-items: center; gap: var(--superego-space-2); padding: 6px 12px; font-size: var(--superego-text-sm); color: var(--superego-muted); }
      .vault-note__path { flex: 1; min-width: 0; font-family: var(--superego-mono); color: var(--superego-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

      .vault-pane { flex: 1; display: flex; height: 100%; min-height: 0; min-width: 0; }
      .vault-pane__side { flex: 0 0 clamp(180px, 35%, 300px); display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--superego-border); }
      .vault-pane__filter { margin: 10px 10px 6px; }
      .vault-pane__warning { margin: 0 10px 6px; font-size: var(--superego-text-sm); color: var(--superego-muted); }
      .vault-pane__list { flex: 1; overflow: auto; padding: 0 6px 24px; display: flex; flex-direction: column; gap: 1px; }
      .vault-pane__row { display: grid; grid-template-columns: 1fr auto; grid-template-areas: "title at" "folder at"; column-gap: 8px; width: 100%; border: 0; background: none; font: inherit; color: var(--superego-text); text-align: left; padding: 5px 8px; border-radius: var(--superego-radius); cursor: default; }
      .vault-pane__row:hover { background: var(--superego-hover); }
      .vault-pane__row.is-current { background: var(--superego-selected); }
      .vault-pane__title { grid-area: title; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .vault-pane__folder { grid-area: folder; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--superego-faint); font-size: var(--superego-text-sm); }
      .vault-pane__folder:empty { display: none; }
      .vault-pane__at { grid-area: at; align-self: center; color: var(--superego-faint); font-size: var(--superego-text-sm); }
      .vault-pane__quiet { padding: 6px 8px; color: var(--superego-muted); font-size: var(--superego-text-sm); }
      .vault-pane__note { flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; }
      .vault-pane__unset { margin: auto; display: flex; flex-direction: column; align-items: center; gap: var(--superego-space-3); color: var(--superego-muted); padding: 24px; text-align: center; }
    `
    // Only this extension's own UI gets it, gone with the UI.
    superego.style(css)
  },
})
