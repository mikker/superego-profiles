// cloud-machines, UI half: a page in the sidebar's footer listing this extension's machines (how each stands, its
// size, what it has cost so far as an estimate) with what can be done to each, the templates, and New. Everything that
// spends money or deletes goes through the daemon half's consent actions, so only the user does it from here. Opening a
// thread of a machine that sleeps wakes it.
import { useEffect, useState } from 'react'
import {
  Button, call, ConfirmDialog, defineUiExtension, Dialog, Glyph, has, HardDrivesIcon, PaneMessage, Select, Switch, TextField,
  useDispatch, useMachines, useMethod, useShell, useValue, WarningIcon,
  type GlyphShape, type MachineEntry,
} from 'superego/ui'
import {
  about, ACTIONS, dollars, METHODS, PAGE, STEP_WORDS, VALUE,
  type MachineView, type Options, type Overview, type Shown, type TemplateView, type Work,
} from './shared.ts'

const SHAPES: Record<Shown, GlyphShape> = {
  creating: 'working', 'setting up': 'working', waking: 'working', deleting: 'working', template: 'working',
  awake: 'done', asleep: 'idle', 'setup failed': 'error', failed: 'error',
}
const WORDS: Record<Shown, string> = {
  creating: 'Creating', 'setting up': 'Setting up', waking: 'Waking', deleting: 'Deleting', template: 'Building template',
  awake: 'Awake', asleep: 'Asleep', 'setup failed': 'Setup failed', failed: 'Failed',
}

/** The machine whose daemon makes them: this computer's, else the first that runs the extension. */
function useHome(): MachineEntry | undefined {
  const machines = useMachines().filter((m) => has(m, `ext:${about.name}`))
  return machines.find((m) => !m.remote) ?? machines[0]
}

const ago = (at: number) => {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

function useAct(machine: MachineEntry) {
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  const act = (id: string, params: Record<string, unknown>) => {
    setError(undefined)
    return dispatch(id, params, { machine: machine.id }).catch((e: Error) => { setError(e.message); throw e })
  }
  return { act, error, setError }
}

function Log({ machine, m, onClose }: { machine: MachineEntry; m: MachineView; onClose(): void }) {
  const kinds = [['setup', 'Setup'], ['create', 'Steps'], ['tools', 'Basics'], ['superego', 'Superego'], ['resume', 'Resume']] as const
  const [kind, setKind] = useState<string>(m.setup ? 'setup' : 'create')
  const live = m.shown === 'creating' || m.shown === 'setting up' || m.shown === 'template'
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setTick((n) => n + 1), 2000)
    return () => clearInterval(timer)
  }, [live])
  const { data } = useMethod<{ text: string }>(machine.id, METHODS.log, { id: m.id, kind }, { refresh: tick, throttleMs: 1000 })
  return (
    <Dialog title={`${m.name} log`} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="cm-log">
        <div className="cm-log__kinds">
          {kinds.map(([k, label]) => <Button key={k} variant={k === kind ? 'default' : 'ghost'} onClick={() => setKind(k)}>{label}</Button>)}
        </div>
        <pre className="cm-log__text superego-selectable">{data?.text || 'Nothing yet.'}</pre>
      </div>
    </Dialog>
  )
}

function workWords(work: Work | null | undefined) {
  if (!work) return undefined
  const parts = [
    work.branches.length ? `${work.branches.length} unlanded branch${work.branches.length === 1 ? '' : 'es'} (${work.branches.slice(0, 3).join(', ')}${work.branches.length > 3 ? ', …' : ''})` : '',
    work.dirty.length ? `uncommitted changes in ${work.dirty.length} worktree${work.dirty.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean)
  return parts.length ? `It has ${parts.join(' and ')}, as of ${ago(work.at)}.` : undefined
}

function Delete({ machine, m, onClose }: { machine: MachineEntry; m: MachineView; onClose(): void }) {
  const dispatch = useDispatch()
  const [work, setWork] = useState<Work | null | undefined>(m.work)
  useEffect(() => {
    let live = true
    call(machine.id, METHODS.work, { id: m.id }).then((w) => { if (live) setWork(w as Work | null) }, () => {})
    return () => { live = false }
  }, [machine.id, m.id])
  const unlanded = workWords(work)
  return (
    <ConfirmDialog title={`Delete ${m.name}?`} tone="danger" confirmLabel="Delete"
      description={`${unlanded ? `${unlanded} ` : ''}Its Box and disk go; this can't be undone.`}
      onConfirm={() => dispatch(ACTIONS.remove, { id: m.id }, { machine: machine.id }).then(() => {})} onClose={onClose} />
  )
}

function Row({ machine, m }: { machine: MachineEntry; m: MachineView }) {
  const { act, error } = useAct(machine)
  const [open, setOpen] = useState<'log' | 'delete'>()
  const busy = m.shown === 'creating' || m.shown === 'setting up' || m.shown === 'waking' || m.shown === 'deleting' || m.shown === 'template'
  return (
    <li className="cm-row">
      <div className="cm-row__head">
        <Glyph shape={SHAPES[m.shown]} label={WORDS[m.shown]} />
        <span className="cm-row__name superego-selectable">{m.name}</span>
        <span className="cm-row__state">{WORDS[m.shown]}</span>
        <span className="cm-row__meta">
          {[m.project?.name, m.size, m.environment].filter(Boolean).join(' · ')}
        </span>
        <span className="cm-row__cost" title="Estimated from the time it was seen awake, at Cubicle's rate for its size">{dollars(m.cost)} so far (est.)</span>
      </div>
      {(m.shown === 'creating' || m.shown === 'template' || m.shown === 'failed') && m.steps.length > 0 && (
        <ol className="cm-steps">
          {m.steps.filter((s) => s.state !== 'skipped').map((s) => (
            <li key={s.step} className={`cm-steps__step cm-steps__step--${s.state}`}>
              <Glyph shape={s.state === 'done' ? 'landed' : s.state === 'failed' ? 'error' : 'working'} />
              {STEP_WORDS[s.step]}{s.note && s.state !== 'failed' ? <span className="cm-row__note"> · {s.note}</span> : null}
            </li>
          ))}
        </ol>
      )}
      {m.error && <p className="cm-row__error superego-selectable">{m.error}</p>}
      {m.warnings.map((w) => <p key={w} className="cm-row__warning superego-selectable"><WarningIcon size={12} aria-hidden /> {w}</p>)}
      {error && <p className="cm-row__error superego-selectable">{error}</p>}
      <div className="cm-row__actions">
        {m.shown === 'failed' && !m.template && <Button variant="primary" onClick={() => void act(ACTIONS.retry, { id: m.id }).catch(() => {})}>Retry</Button>}
        {m.shown === 'asleep' && <Button onClick={() => void act(ACTIONS.wake, { id: m.id }).catch(() => {})}>Wake</Button>}
        {(m.shown === 'awake' || m.shown === 'setup failed') && <Button onClick={() => void act(ACTIONS.sleep, { id: m.id }).catch(() => {})}>Sleep</Button>}
        <Button variant="ghost" onClick={() => setOpen('log')}>{m.setup ? 'Setup log' : 'Log'}</Button>
        {m.project && !busy && (m.shown === 'awake' || m.shown === 'asleep' || m.shown === 'setup failed') && (
          <Button variant="ghost" onClick={() => void act(ACTIONS.setup, { id: m.id }).catch(() => {})}>Run setup again</Button>
        )}
        {m.shown !== 'deleting' && <Button variant="ghost" className="cm-row__delete" onClick={() => setOpen('delete')}>Delete</Button>}
      </div>
      {open === 'log' && <Log machine={machine} m={m} onClose={() => setOpen(undefined)} />}
      {open === 'delete' && <Delete machine={machine} m={m} onClose={() => setOpen(undefined)} />}
    </li>
  )
}

function New({ machine, onClose }: { machine: MachineEntry; onClose(): void }) {
  const { data: options, error: optionsError } = useMethod<Options>(machine.id, METHODS.options, {})
  const { act, error } = useAct(machine)
  const [project, setProject] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [size, setSize] = useState<string | null>(null)
  const [environment, setEnvironment] = useState<string | null>(null)
  const [template, setTemplate] = useState(false)
  const [busy, setBusy] = useState(false)
  const chosen = options?.projects.find((p) => p.id === project)
  useEffect(() => {
    setEnvironment(chosen?.environment ?? null)
    setTemplate(Boolean(chosen?.saveTemplate))
  }, [chosen?.id])
  const sizeNow = size ?? options?.sizes[0]?.id ?? null
  const create = async () => {
    if (!sizeNow) return
    setBusy(true)
    try {
      await act(ACTIONS.create, {
        size: sizeNow, ...(name.trim() ? { name: name.trim() } : {}), ...(project ? { project, saveTemplate: template } : {}),
        ...(environment ? { environment } : project ? { environment: '' } : {}),
      })
      onClose()
    } catch { setBusy(false) }
  }
  return (
    <Dialog title="New cloud machine" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={busy || !sizeNow || Boolean(options?.problem)} onClick={() => void create()}>Create</Button>
    </>}>
      <div className="cm-form">
        {(options?.problem || optionsError) && <p className="cm-row__error">{options?.problem ?? optionsError?.message}</p>}
        <label className="cm-form__field"><span>Project</span>
          <Select options={(options?.projects ?? []).map((p) => ({ value: p.id, label: p.name }))} value={project} onChange={setProject} nullLabel="None" />
        </label>
        <label className="cm-form__field"><span>Name</span>
          <TextField value={name} onChange={(e) => setName(e.target.value.toLowerCase())} placeholder="Automatic" />
        </label>
        <label className="cm-form__field"><span>Size</span>
          <Select options={(options?.sizes ?? []).map((s) => ({ value: s.id, label: `${s.label} · $${s.dollarsPerHour}/h awake` }))} value={sizeNow} onChange={setSize} />
        </label>
        <label className="cm-form__field"><span>Environment</span>
          <Select options={(options?.environments ?? []).map((e) => ({ value: e, label: e }))} value={environment} onChange={setEnvironment} nullLabel="None" />
        </label>
        {project && (
          <div className="cm-form__field">
            <div className="cm-form__switch">
              <Switch checked={template} onChange={setTemplate} label="Save a template after setup" />
              <span aria-hidden>Save a template after setup</span>
            </div>
            {template && (
              <p className="cm-form__note">
                The template is a copy of the disk after <code>.agents/setup</code>, with everything it wrote into the checkout:
                a <code>config/master.key</code> or <code>.env</code> it made is in it, and in every machine made from it.
              </p>
            )}
          </div>
        )}
        {error && <p className="cm-row__error superego-selectable">{error}</p>}
      </div>
    </Dialog>
  )
}

function Templates({ machine, templates, projects }: { machine: MachineEntry; templates: TemplateView[]; projects: Options['projects'] }) {
  const { act, error } = useAct(machine)
  if (!templates.length) return null
  return (
    <section className="cm-section">
      <h3 className="cm-section__title">Templates</h3>
      <ul className="cm-list">
        {templates.map((t) => {
          const project = projects.find((p) => p.id === t.project)
          return (
            <li key={`${t.kind}-${t.project ?? ''}-${t.createdAt}`} className="cm-template">
              <span className="cm-template__name">{t.kind === 'base' ? 'Base' : project?.name ?? t.project}</span>
              <span className="cm-row__meta">{t.size} · {ago(t.createdAt)}</span>
              <Button variant="ghost" onClick={() => void act(ACTIONS.rebuild, t.project ? { project: t.project } : {}).catch(() => {})}>Rebuild</Button>
            </li>
          )
        })}
      </ul>
      {error && <p className="cm-row__error">{error}</p>}
    </section>
  )
}

export function CloudMachines() {
  const machine = useHome()
  const overview = useValue<Overview>(machine, VALUE)
  const { data: options } = useMethod<Options>(machine?.id ?? '', METHODS.options, {}, { enabled: Boolean(machine && overview?.configured) })
  const shell = useShell()
  const [creating, setCreating] = useState(false)
  if (!machine) return <PaneMessage>Cloud machines isn't on any machine here.</PaneMessage>
  if (overview === undefined) return <PaneMessage>Loading…</PaneMessage>
  if (!overview?.configured) {
    return (
      <div className="cm-page cm-page--empty">
        <p>A Cubicle API key in Settings → Cloud machines.</p>
        <Button onClick={() => shell.openSettings('cloud-machines')}>Open Settings</Button>
      </div>
    )
  }
  const machines = overview.machines.filter((m) => !m.template || m.shown === 'failed' || m.shown === 'template')
  return (
    <div className="cm-page">
      <div className="cm-page__bar">
        <Button variant="primary" onClick={() => setCreating(true)}>New</Button>
      </div>
      {machines.length ? <ul className="cm-list">{machines.map((m) => <Row key={m.id} machine={machine} m={m} />)}</ul> : <p className="cm-empty">No cloud machines.</p>}
      <Templates machine={machine} templates={overview.templates} projects={options?.projects ?? []} />
      {creating && <New machine={machine} onClose={() => setCreating(false)} />}
    </div>
  )
}

function Count() {
  const overview = useValue<Overview>(useHome(), VALUE)
  const awake = overview?.machines.filter((m) => m.shown === 'awake' || m.shown === 'setting up' || m.shown === 'creating').length ?? 0
  return awake ? <>{awake}</> : null
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.style(STYLES)
    superego.destination({ id: PAGE, label: 'Cloud machines', icon: <HardDrivesIcon size={14} />, component: CloudMachines, count: Count })
    // A thread of a sleeping cloud machine opened: woken (its daemon there answers once it's up).
    superego.on('select', ({ selection }) => {
      if (!selection) return
      const there = superego.window.machines.find((m) => m.id === selection.machine)
      if (there?.state !== 'disabled') return
      const home = superego.window.machines.find((m) => !m.remote && has(m, `ext:${about.name}`)) ?? superego.window.machines.find((m) => has(m, `ext:${about.name}`))
      if (!home) return
      void superego.dispatch(ACTIONS.wake, { link: selection.machine }, { machine: home.id }).catch((error: Error) => console.error(`cloud-machines: waking: ${error.message}`))
    })
  },
})

const STYLES = `
.cm-page { display: flex; flex-direction: column; gap: var(--superego-space-4); padding: var(--superego-space-4); max-width: 880px; }
.cm-page--empty { align-items: flex-start; color: var(--superego-muted); }
.cm-page__bar { display: flex; justify-content: flex-end; }
.cm-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--superego-space-2); }
.cm-row { display: flex; flex-direction: column; gap: var(--superego-space-2); padding: var(--superego-space-3); border: 1px solid var(--superego-line); border-radius: var(--superego-radius); background: var(--superego-bg); }
.cm-row__head { display: flex; align-items: baseline; gap: var(--superego-space-2); flex-wrap: wrap; min-width: 0; }
.cm-row__head > :first-child { align-self: center; }
.cm-row__name { font-family: var(--superego-mono); font-size: var(--superego-text-mono); color: var(--superego-text); }
.cm-row__state { font-size: var(--superego-text-sm); color: var(--superego-text); }
.cm-row__meta, .cm-row__note { font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-row__cost { margin-left: auto; font-size: var(--superego-text-sm); color: var(--superego-muted); font-variant-numeric: tabular-nums; }
.cm-row__actions { display: flex; align-items: center; gap: var(--superego-space-1); flex-wrap: wrap; }
.cm-row__delete { margin-left: auto; color: var(--superego-status-error-text); }
.cm-row__error { margin: 0; font-size: var(--superego-text-sm); color: var(--superego-status-error-text); }
.cm-row__warning { margin: 0; font-size: var(--superego-text-sm); color: var(--superego-status-blocked-text); display: flex; gap: var(--superego-space-1); align-items: baseline; }
.cm-steps { list-style: none; margin: 0; padding: 0 0 0 var(--superego-space-4); display: flex; flex-direction: column; gap: var(--superego-space-1); font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-steps__step { display: flex; align-items: center; gap: var(--superego-space-2); }
.cm-steps__step--running { color: var(--superego-text); }
.cm-steps__step--failed { color: var(--superego-status-error-text); }
.cm-section { display: flex; flex-direction: column; gap: var(--superego-space-2); }
.cm-section__title { margin: 0; font-size: var(--superego-text-sm); font-weight: 600; color: var(--superego-muted); }
.cm-template { display: flex; align-items: center; gap: var(--superego-space-2); padding: var(--superego-space-1) var(--superego-space-3); }
.cm-template > button { margin-left: auto; }
.cm-template__name { color: var(--superego-text); }
.cm-empty { margin: 0; color: var(--superego-muted); }
.cm-form { display: flex; flex-direction: column; gap: var(--superego-space-3); min-width: min(420px, 80vw); }
.cm-form__field { display: flex; flex-direction: column; gap: var(--superego-space-1); font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-form__switch { display: flex; align-items: center; gap: var(--superego-space-2); color: var(--superego-text); }
.cm-form__note { margin: 0; font-size: var(--superego-text-sm); color: var(--superego-status-blocked-text); line-height: 1.45; }
.cm-log { display: flex; flex-direction: column; gap: var(--superego-space-2); min-width: min(720px, 85vw); }
.cm-log__kinds { display: flex; gap: var(--superego-space-1); flex-wrap: wrap; }
.cm-log__text { margin: 0; max-height: 60vh; overflow: auto; padding: var(--superego-space-3); background: var(--superego-surface); border-radius: var(--superego-radius); font-family: var(--superego-mono); font-size: var(--superego-text-xs); white-space: pre-wrap; }
`
