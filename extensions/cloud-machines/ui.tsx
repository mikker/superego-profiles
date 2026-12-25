// cloud-machines, UI half: the Cloud machines page (each machine as it stands, what it has cost, what can be done with it;
// the templates; what was left behind; New…), and the rows of Settings' "Copied to new cloud VMs". A machine that belongs
// to a thread is lived with in its thread: here it's named by it, slept and woken. A kept one is updated and deleted here
// too. Waking and deleting are the core's (machine.wake, machine.delete); what's asked as one goes is drawn by
// Superego's own row (MachineJob). In a machine's thread, one line: its setup failed. The user's GitHub Apps, one an account, on the
// page and in Settings, and in a project's settings the switch that lets its VMs use its owner's. Everything that spends, deletes or
// gives access is a consent action: only the user does it from here.
import { useEffect, useState } from 'react'
import {
  Button, call, CloudIcon, ConfirmDialog, defineUiExtension, Dialog, DotsThreeIcon, Glyph, has, IconButton, MachineJob, Menu, MoonIcon, PaneMessage, Select, Switch, TextField,
  useDispatch, useLocalState, useMachines, useMethod, useShell, useValue, WarningIcon, XIcon,
  type MachineEntry, type SettingsComponentProps, type SlotProps,
} from 'superego/ui'
import {
  about, ACTIONS, COPIES, dollars, GITHUB, METHODS, PAGE, PROVIDER_NAMES, STEP_WORDS, VALUE,
  type Before, type CopyRow, type GitHubAccessRow, type GitHubApp, type GitHubProject, type GitHubRepository, type GitHubView, type MachineView, type Options, type Overview, type Shown, type TemplateView,
} from './shared.ts'

const WORDS: Record<Shown, string> = {
  creating: 'Making it', 'setting up': 'Setting up', waking: 'Waking', updating: 'Updating Superego', deleting: 'Deleting', template: 'Building a template',
  awake: 'Awake', asleep: 'Asleep', 'setup failed': 'Awake, setup failed', failed: 'Failed', unknown: 'Not known',
}
const BUSY = new Set<Shown>(['creating', 'setting up', 'waking', 'updating', 'deleting', 'template'])

/** Whether a machine's own daemon runs this: never one of the machines made here, whatever that says of itself. */
const runsIt = (m: MachineEntry) => m.owner === undefined && has(m, `ext:${about.name}`)

/** Whether this window is in a browser; and whether a page of a machine's own loopback address opens where this window is. */
const inBrowser = () => /^https?:$/.test(window.location.protocol)
const isHere = (m: MachineEntry) => !m.remote && (!inBrowser() || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname))

/** The machine whose daemon makes them: this computer's, else the first that runs the extension. */
function useHome(): MachineEntry | undefined {
  const machines = useMachines().filter(runsIt)
  return machines.find((m) => !m.remote) ?? machines[0]
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const DAY = 24 * 3600_000
const ago = (at: number) => {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}
const old = (at: number) => { const days = Math.floor((Date.now() - at) / DAY); return days < 1 ? 'Made today' : `${count(days, 'day')} old` }
const provider = (id: string) => PROVIDER_NAMES[id] ?? id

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
  const live = BUSY.has(m.shown)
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

/**
 * Asked before a kept one goes. One the core has is put away first (what isn't landed is asked about, its branches
 * brought here), so only what works there now is said; one it never had goes as it is.
 */
function Delete({ machine, m, onClose }: { machine: MachineEntry; m: MachineView; onClose(): void }) {
  const dispatch = useDispatch()
  const [before, setBefore] = useState<Before>()
  useEffect(() => {
    let live = true
    call(machine.id, METHODS.work, { id: m.id }).then((b) => { if (live) setBefore(b as Before) }, (error: Error) => console.error(`cloud-machines: what works on ${m.name}: ${error.message}`))
    return () => { live = false }
  }, [machine.id, m.id])
  const at = [...before?.working ?? [], ...before?.waiting ?? []]
  const said = m.owned
    ? `What isn’t committed is asked about, and its branches come to this computer first.${at.length ? ` At work or waiting there: ${at.join(', ')}.` : ''}`
    : 'Whatever is on it goes with it.'
  return (
    <ConfirmDialog title={`Delete ${m.name}?`} tone="danger" confirmLabel="Delete" description={said} onClose={onClose}
      onConfirm={() => (m.owned ? dispatch('machine.delete', { id: m.link, thread: null }, { machine: machine.id }) : dispatch(ACTIONS.remove, { id: m.id }, { machine: machine.id })).then(() => {})} />
  )
}

/** Its mark: a thread's is a cloud, a kept one its letters in its colour; a moon, asleep. */
function Mark({ m, entry }: { m: MachineView; entry: MachineEntry | undefined }) {
  if (BUSY.has(m.shown)) return <span className="cm-row__mark"><Glyph shape="working" label={WORDS[m.shown]} /></span>
  if (m.shown === 'failed') return <span className="cm-row__mark cm-row__mark--error"><Glyph shape="error" label={WORDS.failed} /></span>
  if (m.shown === 'asleep') return <span className="cm-row__mark"><MoonIcon size={15} aria-hidden /></span>
  if (entry && entry.thread === undefined && entry.colour) {
    return <span className="cm-row__mark cm-row__letters" style={{ color: `var(--superego-machine-${entry.colour})` }} aria-hidden>{m.name.slice(0, 2)}</span>
  }
  return <span className="cm-row__mark"><CloudIcon size={15} aria-hidden /></span>
}

/** How it stands, whose it is, and when it goes: one line. */
function stands(m: MachineView) {
  const step = m.steps.find((s) => s.state === 'running')
  const days = m.shown === 'asleep' && m.expiresAt ? Math.max(0, Math.ceil((m.expiresAt - Date.now()) / DAY)) : undefined
  return [
    (m.shown === 'creating' || m.shown === 'template' || m.shown === 'setting up') && step ? STEP_WORDS[step.step] : WORDS[m.shown],
    m.project?.name, provider(m.provider),
    // A kept one is started before that, so it isn't.
    days === undefined || !m.thread ? undefined : days ? `Deleted by ${provider(m.provider)} in ${count(days, 'day')}` : `Deleted by ${provider(m.provider)} today`,
  ].filter(Boolean).join(' · ')
}

function Row({ machine, m }: { machine: MachineEntry; m: MachineView }) {
  const { act, error } = useAct(machine)
  const dispatch = useDispatch()
  const entry = useMachines().find((x) => x.id === m.link)
  const [open, setOpen] = useState<'log' | 'delete' | 'github'>()
  const github = useValue<GitHubView>(machine, GITHUB)
  const run = (id: string, params: Record<string, unknown> = { id: m.id }) => void act(id, params).catch(() => { /* said on the row */ })
  const wake = () => run('machine.wake', { id: m.link })
  const awake = m.shown === 'awake' || m.shown === 'setup failed'
  // One of a thread's own goes with its thread, archived there.
  const kept = !m.thread && !m.template
  // One with something on it isn't deleted before it can be brought home: why not is said on its row.
  const goes = kept && m.shown !== 'deleting' && (m.owned || m.removable)
  const thread = m.thread && m.link && !m.thread.startsWith('start.') ? { machine: m.link, thread: m.thread } : undefined
  return (
    <li className="cm-row">
      <Mark m={m} entry={entry} />
      <div className="cm-row__what">
        {thread
          ? <button type="button" className="cm-row__name cm-row__name--link" onClick={() => void dispatch('thread.select', thread).catch((e: Error) => console.error(`cloud-machines: showing ${m.name}: ${e.message}`))}>{m.name}</button>
          : <span className="cm-row__name superego-selectable">{m.name}</span>}
        <span className="cm-row__stands">{stands(m)}</span>
      </div>
      <span className="cm-row__cost" title={`Estimated from the time it was awake, at ${provider(m.provider)}’s rate for its size (${m.size})`}>{dollars(m.cost)}</span>
      <div className="cm-row__actions">
        {m.retry ? <Button variant="primary" onClick={() => m.retry === 'wake' ? wake() : run(ACTIONS.retry)}>Retry</Button>
          : m.shown === 'asleep' ? <Button onClick={wake}>Wake</Button>
          : awake ? <Button onClick={() => run(ACTIONS.sleep)}>Sleep</Button> : null}
        <Menu.Root>
          <Menu.Trigger render={<IconButton variant="ghost" label={`More for ${m.name}`}><DotsThreeIcon size={16} aria-hidden /></IconButton>} />
          <Menu.Popup align="end">
            <Menu.Item onClick={() => setOpen('log')}>Show log…</Menu.Item>
            {awake && m.project && <Menu.Item onClick={() => run(ACTIONS.setup)}>Run setup again</Menu.Item>}
            {awake && kept && m.owned && <Menu.Item onClick={() => run(ACTIONS.update)}>Update Superego</Menu.Item>}
            {kept && m.owned && Boolean(github?.apps.length) && <Menu.Item onClick={() => setOpen('github')}>GitHub access…</Menu.Item>}
            {goes && <Menu.Separator />}
            {goes && <Menu.Item onClick={() => setOpen('delete')}>Delete…</Menu.Item>}
          </Menu.Popup>
        </Menu.Root>
      </div>
      {(m.error || error || m.warnings.length > 0) && (
        <div className="cm-row__said">
          {m.error && <p className="cm-row__error superego-selectable">{m.error}</p>}
          {error && <p className="cm-row__error superego-selectable" role="alert">{error}</p>}
          {m.warnings.map((w) => <p key={w} className="cm-row__warning superego-selectable"><WarningIcon size={12} aria-hidden /> {w}</p>)}
        </div>
      )}
      {kept && entry && <div className="cm-row__job"><MachineJob machine={entry} /></div>}
      {open === 'log' && <Log machine={machine} m={m} onClose={() => setOpen(undefined)} />}
      {open === 'github' && <Access machine={machine} m={m} onClose={() => setOpen(undefined)} />}
      {open === 'delete' && <Delete machine={machine} m={m} onClose={() => setOpen(undefined)} />}
    </li>
  )
}

/** What a kept one has GitHub access to: its own checkout's by that project's switch, others that are on as the user says here. */
function Access({ machine, m, onClose }: { machine: MachineEntry; m: MachineView; onClose(): void }) {
  const [times, setTimes] = useState(0)
  const { data: rows, error: failed, loading, refetch } = useMethod<GitHubAccessRow[]>(machine.id, METHODS.githubAccess, { id: m.id }, { refresh: times, throttleMs: 0 })
  const { act, error } = useAct(machine)
  const again = () => setTimes((n) => n + 1)
  return (
    <Dialog title={`GitHub access on ${m.name}`} onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="cm-form">
        {!rows && loading && <p className="cm-empty">Loading…</p>}
        {failed && <p className="cm-row__error superego-selectable" role="alert">{failed.message} <Button onClick={() => refetch()}>Try again</Button></p>}
        {rows && !rows.length && <p className="cm-empty">No project has GitHub access yet. It’s turned on in a project’s settings.</p>}
        {rows?.map((r) => (
          <div key={`${r.project} ${r.repository}`} className="cm-copies__row">
            <div className="cm-row__what"><span className="cm-row__name">{r.repository}</span><span className="cm-row__stands">{r.own ? `${r.name}, its own` : r.name}</span></div>
            <Switch label={r.repository} checked={r.own || r.on} disabled={r.own} onChange={(on) => void act(ACTIONS.githubOn, { id: m.id, project: r.project, repository: r.repository, on }).then(again, () => { /* said below */ })} />
          </div>
        ))}
        {error && <p className="cm-row__error superego-selectable" role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}

/** Counted up as the user comes back to this window: what they did on GitHub meanwhile is asked about. */
function useReturned() {
  const [times, setTimes] = useState(0)
  useEffect(() => {
    const back = () => setTimes((n) => n + 1)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [])
  return times
}

/**
 * Which account to connect: the user's own, or an organization's by its name, each with an App of its own. `owner`: the
 * one a project's repository is in, where it's asked from there.
 */
function Connect({ machine, github, owner, onClose }: { machine: MachineEntry; github: GitHubView; owner?: { owner: string; organization?: true }; onClose(): void }) {
  const { act, error } = useAct(machine)
  const own = github.apps.some((a) => !a.organization)
  const [kind, setKind] = useState<string | null>(owner?.organization || own ? 'organization' : 'own')
  const [name, setName] = useState(owner?.organization ? owner.owner : '')
  const [busy, setBusy] = useState(false)
  /** In a browser, a page is opened by a press, not by an answer that comes after one. */
  const [ready, setReady] = useState<string>()
  const organization = kind === 'organization' ? name.trim() : undefined
  const go = () => {
    if (busy || organization === '') return
    setBusy(true)
    void act(ACTIONS.githubConnect, organization !== undefined ? { organization } : owner && !owner.organization ? { account: owner.owner } : {}).then((begun) => {
      const { url } = begun as { url: string }
      if (inBrowser()) return setReady(url)
      window.open(url, '_blank', 'noopener,noreferrer')
      onClose()
    }, () => setBusy(false))
  }
  return (
    <Dialog title="Connect GitHub" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      {ready ? <a className="superego-button superego-button--primary" href={ready} target="_blank" rel="noreferrer" onClick={() => setTimeout(onClose)}>Open GitHub</a>
        : <Button variant="primary" disabled={busy || organization === ''} onClick={go}>Go on to GitHub</Button>}
    </>}>
      <form className="cm-form" onSubmit={(e) => { e.preventDefault(); go() }}>
        <label className="cm-form__field"><span>Whose repositories</span>
          <Select aria-label="Whose repositories" value={kind} onChange={setKind} options={[...(own ? [] : [{ value: 'own', label: owner && !owner.organization ? `Your own account (${owner.owner})` : 'Your own account' }]), { value: 'organization', label: 'An organization’s' }]} />
        </label>
        {kind === 'organization' && (
          <label className="cm-form__field"><span>Organization</span>
            <TextField autoFocus={!name} aria-label="Organization" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {kind === 'organization' && <p className="cm-empty">Only its owners, and those they let manage all its GitHub Apps, can connect it.</p>}
        {error && <p className="cm-row__error superego-selectable" role="alert">{error}</p>}
      </form>
    </Dialog>
  )
}

/** One being made, waited for in the browser. */
function Connecting({ machine, connecting }: { machine: MachineEntry; connecting: NonNullable<GitHubView['connecting']> }) {
  const { act, error } = useAct(machine)
  return (
    <div className="cm-copies__row">
      <div className="cm-row__what">
        <span className="cm-row__name superego-selectable">Confirm the App{connecting.organization ? ` for ${connecting.organization}` : ''} in the browser on {isHere(machine) ? 'this computer' : machine.label}</span>
        <span className="cm-row__stands superego-selectable">
          {connecting.who ? `Page not found on GitHub? ${connecting.who}` : 'Closed the page? Cancel, and connect again.'}
        </span>
        {error && <span className="cm-row__error superego-selectable" role="alert">{error}</span>}
      </div>
      <div className="cm-row__actions"><Button onClick={() => void act(ACTIONS.githubCancel, {}).catch(() => { /* said beside it */ })}>Cancel</Button></div>
    </div>
  )
}

/** An account connected: where its App is, and letting go of it. */
function Account({ machine, app, onLeft }: { machine: MachineEntry; app: GitHubApp; onLeft(): void }) {
  const { act } = useAct(machine)
  const [asking, setAsking] = useState(false)
  const none = app.repositories?.length === 0 && !app.all
  return (
    <div className="cm-copies__row" data-owner={app.owner}>
      <div className="cm-row__what">
        <span className="cm-row__name superego-selectable">{app.owner}</span>
        <span className="cm-row__stands superego-selectable">{app.name} · {
          app.all ? 'all repositories' : !app.repositories ? 'asking where it’s installed' : none ? 'on no repositories yet' : `on ${app.repositories.map((r) => r.slice(r.indexOf('/') + 1)).join(', ')}${app.more ? ' and more' : ''}`
        }</span>
        {app.problem && <span className="cm-row__error superego-selectable" role="alert">{app.problem}</span>}
      </div>
      <div className="cm-row__actions">
        <Button variant={none ? 'primary' : 'default'} onClick={() => window.open(app.install, '_blank', 'noopener,noreferrer')}>Choose repositories</Button>
        <Button onClick={() => setAsking(true)}>Disconnect…</Button>
      </div>
      {asking && (
        <ConfirmDialog title={`Disconnect ${app.owner}?`} tone="danger" confirmLabel="Disconnect" onClose={() => setAsking(false)}
          description="GitHub access goes off for every project of its repositories. The App’s key is removed from this computer."
          onConfirm={() => act(ACTIONS.githubDisconnect, { owner: app.owner }).then(onLeft)} />
      )}
    </div>
  )
}

/** Where it's connected, said on another computer: the way goes by a page of that one's own. */
const connectThere = (machine: MachineEntry) => `Connect in Superego on ${machine.label}.`

/** The user's GitHub Apps, one for each account connected: made, put on repositories, let go of. */
export function GitHub({ machine }: { machine: MachineEntry }) {
  const github = useValue<GitHubView>(machine, GITHUB)
  const returned = useReturned()
  useMethod(machine.id, METHODS.github, {}, { enabled: Boolean(github?.apps.length), refresh: returned })
  const [picking, setPicking] = useState(false)
  /** Where the App that was let go of last is deleted. */
  const [left, setLeft] = useState<GitHubApp>()
  if (!github) return null
  const { apps, connecting } = github
  const again = left && apps.some((a) => a.owner === left.owner)
  return (
    <div className="cm-github">
      {apps.map((app) => <Account key={app.owner} machine={machine} app={app} onLeft={() => setLeft(app)} />)}
      {connecting ? <Connecting machine={machine} connecting={connecting} /> : (
        <div className="cm-copies__row">
          <div className="cm-row__what">
            {!apps.length && <span className="cm-row__name">Not connected</span>}
            {!apps.length && <span className="cm-row__stands">With a GitHub App of your own, agents on cloud VMs push branches and open pull requests.</span>}
            {!isHere(machine) && <span className="cm-row__stands">{connectThere(machine)}</span>}
          </div>
          {isHere(machine) && <div className="cm-row__actions"><Button variant={apps.length ? 'default' : 'primary'} onClick={() => setPicking(true)}>{apps.length ? 'Connect another account…' : 'Connect GitHub…'}</Button></div>}
        </div>
      )}
      {left && !again && <p className="cm-github__note">{left.owner}’s App is still on GitHub. <a href={left.settings} target="_blank" rel="noreferrer">Delete it there</a></p>}
      {github.problem && <p className="cm-row__error superego-selectable" role="alert">{github.problem}</p>}
      {picking && <Connect machine={machine} github={github} onClose={() => setPicking(false)} />}
    </div>
  )
}
function GitHubSettings({ target }: SettingsComponentProps) {
  const machine = useMachines().find((m) => m.id === target)
  return machine && runsIt(machine) ? <GitHub machine={machine} /> : null
}

/**
 * In a project's settings, after its VMs' environment: for each repository its checkouts here are of, whether its VMs may
 * use the user's GitHub App for it, or what's missing. Asked of the computer that makes the VMs alone: a project's
 * settings on a VM would have the VM say it.
 */
export function ProjectGitHub({ machine, project }: SlotProps['project.settings']) {
  return runsIt(machine) ? <ProjectRepositories machine={machine} project={project} /> : null
}
function ProjectRepositories({ machine, project }: SlotProps['project.settings']) {
  const github = useValue<GitHubView>(machine, GITHUB)
  const returned = useReturned()
  const { data, error } = useMethod<GitHubProject>(machine.id, METHODS.githubProject, { id: project.id }, { refresh: `${returned} ${JSON.stringify([github?.apps, github?.projects])}`, throttleMs: 300 })
  if (data?.repositories.length) return <>{data.repositories.map((its) => <Repository key={its.repository} machine={machine} project={project.id} github={github ?? undefined} its={its} several={data.repositories.length > 1} />)}</>
  return (
    <div className="setting project-setting" data-key="cloudGitHub">
      <div className="setting__label">
        <div>GitHub access on cloud VMs</div>
        <div className="settings__note superego-selectable">{error ? error.message : data ? 'Its origin isn’t a repository on github.com.' : 'Loading…'}</div>
      </div>
      <div className="setting__control"><Switch label="GitHub access on cloud VMs" checked={false} disabled onChange={() => {}} /></div>
    </div>
  )
}
function Repository({ machine, project, github, its, several }: { machine: MachineEntry; project: string; github: GitHubView | undefined; its: GitHubRepository; several: boolean }) {
  const { act, error } = useAct(machine)
  const [connecting, setConnecting] = useState(false)
  const { fix, missing } = its
  /** Being connected, from here or anywhere. */
  const underway = fix?.connect && github?.connecting
  const title = `GitHub access on cloud VMs${several ? `: ${its.repository}` : ''}`
  return (
    <div className="setting project-setting" data-key="cloudGitHub" data-repository={its.repository}>
      <div className="setting__label">
        <div>{title}</div>
        <div className="settings__note superego-selectable">
          {missing ?? `Agents there can push to ${its.repository}, any branch GitHub doesn’t protect, and open pull requests as the App. A push runs the repository’s workflows, so agents there can reach the secrets those use.`}
          {fix?.connect && !isHere(machine) && ` ${connectThere(machine)}`}
          {fix?.url && <> <a href={fix.url} target="_blank" rel="noreferrer">{fix.label}</a></>}
        </div>
        {underway && <Connecting machine={machine} connecting={underway} />}
        {(error ?? (fix?.connect && github?.problem)) && <div className="setting__error superego-selectable" role="alert">{error ?? github?.problem}</div>}
      </div>
      <div className="setting__control cm-github__control">
        {fix?.connect && !underway && isHere(machine) && <Button onClick={() => setConnecting(true)}>{fix.label}…</Button>}
        {connecting && github && fix?.connect && <Connect machine={machine} github={github} owner={fix.connect} onClose={() => setConnecting(false)} />}
        <Switch label={title} checked={its.on} disabled={Boolean(missing) && !its.on} onChange={(on) => void act(ACTIONS.githubAllow, { project, repository: its.repository, on }).catch(() => { /* said beside it */ })} />
      </div>
    </div>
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
    setSize(chosen?.size ?? null)
  }, [chosen?.id])
  const sizeNow = size ?? options?.sizes[0]?.id ?? null
  const create = async () => {
    if (!sizeNow) return
    setBusy(true)
    try {
      await act(ACTIONS.create, {
        size: sizeNow, name: name.replace(/^-+|-+$/g, ''), ...(project ? { project, saveTemplate: template } : {}),
        ...(environment ? { environment } : project ? { environment: '' } : {}),
      })
      onClose()
    } catch { setBusy(false) }
  }
  return (
    <Dialog title="New cloud machine" onClose={onClose} footer={<>
      <Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" disabled={busy || !name || !sizeNow || Boolean(options?.problem)} onClick={() => void create()}>Create</Button>
    </>}>
      <div className="cm-form">
        {(options?.problem || optionsError) && <p className="cm-row__error">{options?.problem ?? optionsError?.message}</p>}
        <label className="cm-form__field"><span>Name</span>
          <TextField autoFocus value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-'))} />
        </label>
        <label className="cm-form__field"><span>Project</span>
          <Select options={(options?.projects ?? []).map((p) => ({ value: p.id, label: p.name }))} value={project} onChange={setProject} nullLabel="None" />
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
                The template is a copy of the whole disk after <code>.agents/setup</code>: everything it wrote, in the checkout
                and beyond it (a <code>config/master.key</code>, <code>.env</code>, <code>~/.npmrc</code> or <code>~/.netrc</code>),
                is in it, in every machine made from it, and in reach of anyone in your Cubicle organization.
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
  const [asking, setAsking] = useState<{ t: TemplateView; what: 'rebuild' | 'delete' }>()
  if (!templates.length) return null
  const nameOf = (t: TemplateView) => t.kind === 'base' ? 'the template for any project' : `${projects.find((p) => p.id === t.project)?.name ?? t.project}’s template`
  return (
    <section className="cm-section">
      <h3 className="cm-section__title">Templates</h3>
      <ul className="cm-list">
        {templates.map((t) => (
          <li key={t.snapshot} className="cm-row">
            <div className="cm-row__what">
              <span className="cm-row__name">{t.kind === 'base' ? 'Any project' : projects.find((p) => p.id === t.project)?.name ?? t.project}</span>
              <span className="cm-row__stands">{provider(t.provider)} · {old(t.createdAt)}</span>
            </div>
            <div className="cm-row__actions">
              <Button onClick={() => setAsking({ t, what: 'rebuild' })}>Rebuild</Button>
              <Menu.Root>
                <Menu.Trigger render={<IconButton variant="ghost" label={`More for ${nameOf(t)}`}><DotsThreeIcon size={16} aria-hidden /></IconButton>} />
                <Menu.Popup align="end"><Menu.Item onClick={() => setAsking({ t, what: 'delete' })}>Delete…</Menu.Item></Menu.Popup>
              </Menu.Root>
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="cm-row__error">{error}</p>}
      {asking?.what === 'rebuild' && (
        <ConfirmDialog title={`Rebuild ${nameOf(asking.t)}?`} confirmLabel="Rebuild" onClose={() => setAsking(undefined)}
          description="A small VM makes it again from scratch, then goes. This one is replaced once the new one is saved."
          onConfirm={() => act(ACTIONS.rebuild, asking.t.project ? { project: asking.t.project } : {}).then(() => {})} />
      )}
      {asking?.what === 'delete' && (
        <ConfirmDialog title={`Delete ${nameOf(asking.t)}?`} tone="danger" confirmLabel="Delete" onClose={() => setAsking(undefined)}
          description="New machines start without it until one is saved again."
          onConfirm={() => act(ACTIONS.forget, { snapshot: asking.t.snapshot }).then(() => {})} />
      )}
    </section>
  )
}

/** Boxes with this extension's label that nothing here knows of: stopped already, so they cost nothing. */
function LeftBehind({ machine, left }: { machine: MachineEntry; left: NonNullable<Overview['left']> }) {
  const { act, error } = useAct(machine)
  const [asking, setAsking] = useState<(typeof left)[number]>()
  return (
    <section className="cm-section">
      <h3 className="cm-section__title">Left behind</h3>
      <ul className="cm-list">
        {left.map((x) => (
          <li key={x.box} className="cm-row">
            <div className="cm-row__what">
              <span className="cm-row__name superego-selectable">{x.name}</span>
              <span className="cm-row__stands">{x.running ? 'Stopping' : 'Stopped'} · {provider(x.provider)} · Made from here, by nothing here now</span>
            </div>
            <div className="cm-row__actions"><Button onClick={() => setAsking(x)}>Delete…</Button></div>
          </li>
        ))}
      </ul>
      {error && <p className="cm-row__error">{error}</p>}
      {asking && (
        <ConfirmDialog title={`Delete ${asking.name}?`} tone="danger" confirmLabel="Delete" description="Whatever is on it goes with it." onClose={() => setAsking(undefined)}
          onConfirm={() => act(ACTIONS.removeLeft, { box: asking.box }).then(() => {})} />
      )}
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
  if (!overview) return <PaneMessage>Loading…</PaneMessage>
  return (
    <div className="cm-page">
      <div className="cm-page__bar">
        <h2 className="cm-page__title">Cloud machines</h2>
        {overview.configured ? <Button onClick={() => setCreating(true)}>New…</Button> : <Button onClick={() => shell.openSettings(`${machine.id}#extensions`)}>Open Settings</Button>}
      </div>
      {overview.problem && <p className="cm-row__warning superego-selectable"><WarningIcon size={12} aria-hidden /> {overview.problem}</p>}
      {!overview.configured && <p className="cm-empty">Needs a Cubicle API key.</p>}
      {overview.machines.length > 0 && <ul className="cm-list">{overview.machines.map((m) => <Row key={m.id} machine={machine} m={m} />)}</ul>}
      {overview.configured && !overview.machines.length && <p className="cm-empty">None yet. A thread gets one of its own from New cloud VM, where it starts.</p>}
      {overview.left && <LeftBehind machine={machine} left={overview.left} />}
      <Templates machine={machine} templates={overview.templates} projects={options?.projects ?? []} />
      {overview.configured && (
        <section className="cm-section">
          <h3 className="cm-section__title">GitHub</h3>
          <GitHub machine={machine} />
        </section>
      )}
      {creating && <New machine={machine} onClose={() => setCreating(false)} />}
    </div>
  )
}

/** Settings' "Copied to new cloud VMs": a switch each, with what's there to copy. */
export function Copies({ target, section }: SettingsComponentProps) {
  const dispatch = useDispatch()
  const [error, setError] = useState<string>()
  /** Changed here, until the section says so too. */
  const [changed, setChanged] = useState<Record<string, boolean>>({})
  useEffect(() => setChanged({}), [section.data])
  const rows = (section.data as { rows?: CopyRow[] } | undefined)?.rows ?? []
  const set = (key: string, value: boolean) => {
    setError(undefined)
    setChanged((v) => ({ ...v, [key]: value }))
    dispatch('settings.set', { key, value }, { machine: target }).catch((e: Error) => {
      console.error(`cloud-machines: changing ${key}: ${e.message}`)
      setChanged((v) => ({ ...v, [key]: !value }))
      setError(e.message)
    })
  }
  return (
    <div className="cm-copies">
      {rows.map((r) => {
        const on = changed[r.key] ?? r.on
        return (
          <div key={r.key} className="cm-copies__row">
            <div className="cm-row__what">
              <span className="cm-row__name">{r.title}</span>
              <span className="cm-row__stands">{r.detail}</span>
            </div>
            <Switch label={r.title} checked={on} disabled={r.missing === true && !on} onChange={(value) => set(r.key, value)} />
          </div>
        )
      })}
      {error && <p className="cm-row__error" role="alert">{error}</p>}
    </div>
  )
}

/** How long a failed setup is said in a kept machine's threads, whichever they are: it isn't theirs alone. */
const SAID_FOR = DAY

/** In a machine's own thread: its setup failed, which stops nothing, so nothing else would say so. Until it's put away, or run again. */
export function SetupFailed({ machine, thread }: SlotProps['composer.above']) {
  // Its lanes' threads are told by it.
  const its = machine.owner === about.name && !thread.archived && (machine.thread === undefined || machine.thread === thread.id)
  return its ? <SetupFailedOn machine={machine} own={machine.thread !== undefined} /> : null
}
function SetupFailedOn({ machine, own }: { machine: MachineEntry; own: boolean }) {
  const home = useHome()
  const m = useValue<Overview>(home, VALUE)?.machines.find((x) => x.link === machine.id)
  /** The failure put away, by when it was: the next is said. For every window here, and all of the machine's threads. */
  const [away, setAway] = useLocalState(`cloud-machines.setup.${machine.id}`, 0, { shared: true })
  const [log, setLog] = useState(false)
  const setup = m?.setup
  if (!home || !m || setup?.state !== 'failed' || setup.at === away || (!own && Date.now() - setup.at > SAID_FOR)) return null
  return (
    <div className="cm-note" role="status">
      <WarningIcon size={13} aria-hidden />
      <span className="cm-note__said superego-selectable">{setup.said ?? '.agents/setup failed'}</span>
      <Button variant="ghost" onClick={() => setLog(true)}>Show log</Button>
      <IconButton variant="ghost" label="Dismiss" onClick={() => setAway(setup.at)}><XIcon size={13} aria-hidden /></IconButton>
      {log && <Log machine={home} m={m} onClose={() => setLog(false)} />}
    </div>
  )
}

/** Those that run, and cost: whatever else is wrong with one. */
const RUNS = new Set<Shown>(['creating', 'template', 'setting up', 'waking', 'updating', 'awake', 'setup failed'])
function Count() {
  const overview = useValue<Overview>(useHome(), VALUE)
  const awake = overview?.machines.filter((m) => RUNS.has(m.shown)).length ?? 0
  return awake ? <>{awake}</> : null
}

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.style(STYLES)
    superego.destination({ id: PAGE, label: 'Cloud machines', icon: <CloudIcon size={14} />, component: CloudMachines, count: Count })
    superego.settings(COPIES, Copies)
    superego.settings(GITHUB, GitHubSettings)
    superego.slot('project.settings', ProjectGitHub)
    superego.slot('composer.above', SetupFailed)
  },
})

const STYLES = `
.cm-page { box-sizing: border-box; width: 100%; max-width: 820px; margin: 0 auto; padding: var(--superego-space-6); }
.cm-page__bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--superego-space-3); }
.cm-page__title { margin: 0; font-size: 18px; font-weight: 600; }
.cm-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--superego-line); }
.cm-row { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto auto; align-items: center; gap: 2px 10px; padding: 11px 0; border-top: 1px solid var(--superego-line); font-size: var(--superego-text-ui); }
.cm-list > .cm-row:first-child { border-top: 0; }
.cm-row__mark { grid-column: 1; align-self: start; display: grid; place-items: center; width: 18px; height: 20px; color: var(--superego-muted); }
.cm-row__mark--error { color: var(--superego-status-error-text); }
.cm-row__letters { font-size: var(--superego-text-xs); font-weight: 600; text-transform: uppercase; }
.cm-row__what { grid-column: 2; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; }
.cm-row__name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--superego-text); }
.cm-row__name--link { all: unset; box-sizing: border-box; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: default; }
.cm-row__name--link:hover { text-decoration: underline; text-underline-offset: 3px; }
.cm-row__name--link:focus-visible { outline: 2px solid var(--superego-focus, var(--superego-accent)); outline-offset: 2px; border-radius: var(--superego-radius-xs); }
.cm-row__stands { font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-row__cost { grid-column: 3; font-size: var(--superego-text-sm); color: var(--superego-muted); font-variant-numeric: tabular-nums; }
.cm-row__actions { grid-column: 4; display: flex; align-items: center; gap: var(--superego-space-1); }
.cm-row__said, .cm-row__job { grid-column: 2 / -1; min-width: 0; }
.cm-row__job:empty { display: none; }
.cm-row__error, .cm-row__warning { margin: 4px 0 0; font-size: var(--superego-text-sm); line-height: 1.45; }
.cm-row__error { color: var(--superego-status-error-text); }
.cm-row__warning { display: flex; align-items: baseline; gap: var(--superego-space-1); color: var(--superego-status-blocked-text); }
.cm-row__warning > svg { flex: none; }
.cm-note { display: flex; align-items: center; gap: var(--superego-space-2); padding: 0 var(--superego-space-1) 0 var(--superego-space-3); font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-note > svg { flex: none; }
.cm-note__said { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-section { margin-top: 26px; }
.cm-section__title { margin: 0 0 6px; font-size: var(--superego-text-sm); font-weight: 600; color: var(--superego-muted); }
.cm-empty { margin: var(--superego-space-3) 0 0; color: var(--superego-muted); }
.cm-copies__row { display: flex; align-items: center; gap: var(--superego-space-4); padding: 12px 0; border-top: 1px solid var(--superego-line); font-size: var(--superego-text-ui); }
.cm-copies__row:first-child { border-top: 0; }
.cm-copies__row > .cm-row__what { flex: 1; }
.cm-section > .cm-github { border-top: 1px solid var(--superego-line); }
.cm-github .cm-row__name, .cm-github .cm-row__stands { white-space: normal; }
.cm-github__control { display: flex; align-items: center; gap: var(--superego-space-3); }
.cm-github a, .project-setting[data-key="cloudGitHub"] a { color: var(--superego-accent); }
.cm-github__note { margin: 4px 0 0; font-size: var(--superego-text-sm); color: var(--superego-muted); }
.setting__label > .cm-copies__row { border-top: 0; padding: var(--superego-space-2) 0 0; }
.cm-form { display: flex; flex-direction: column; gap: var(--superego-space-3); min-width: min(420px, 80vw); }
.cm-form__field { display: flex; flex-direction: column; gap: var(--superego-space-1); font-size: var(--superego-text-sm); color: var(--superego-muted); }
.cm-form__switch { display: flex; align-items: center; gap: var(--superego-space-2); color: var(--superego-text); }
.cm-form__note { margin: 0; font-size: var(--superego-text-sm); color: var(--superego-status-blocked-text); line-height: 1.45; }
.cm-log { display: flex; flex-direction: column; gap: var(--superego-space-2); min-width: min(720px, 85vw); }
.cm-log__kinds { display: flex; gap: var(--superego-space-1); flex-wrap: wrap; }
.cm-log__text { margin: 0; max-height: 60vh; overflow: auto; padding: var(--superego-space-3); background: var(--superego-surface); border-radius: var(--superego-radius); font-family: var(--superego-mono); font-size: var(--superego-text-xs); white-space: pre-wrap; }
`
