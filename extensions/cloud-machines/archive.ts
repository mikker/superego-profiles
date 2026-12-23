// What a VM has, brought home before it's deleted. An inventory of it is taken there (box/inventory.py: every ref,
// worktree, stash and file not committed); the user is asked about what isn't committed, which is committed there or
// goes with the VM; every commit is fetched into branches and tags of the checkout here, a name taken here by other
// commits asked about; and the inventory is taken again: whatever changed meanwhile that this didn't do starts it over.
// Its print is what was agreed to and brought. Nothing here deletes anything.
//
// It may be run again from its top at any point (a question's answer comes to another run of it), so it takes up what's
// done from the VM and the checkout as they are, and from what it wrote down (`Remembered`).
import { createHash } from 'node:crypto'
import type { Brought, JobHandle, JobQuestion } from 'superego'
import type { Git } from './local.ts'

type LooseFile = { path: string; state: string; index: string; hash: string; stuck?: true }
type Tree = { path: string; head: string | null; branch?: string | null; files: LooseFile[] }
type Ref = { name: string; object: string; commit: string | null }
type Repo = { dir: string; missing?: true; refs: Ref[]; trees: Tree[]; stashes: { commit: string; title: string }[]; pushed?: string[] }
export type Inventory = { repos: Repo[] }

/** A repository there: `checkout`, the folder here that takes its commits, if there is one; `own`, its thread's branch. */
export type Place = { dir: string; name: string; checkout?: string; own?: string; from?: string }

export type HandOver = { message: string; commit: { path: string; add: string[] }[]; out: { dir: string; commits: string[] }[] }

/** What an archive wrote down as it went, for its next run. */
export type Remembered = {
  /** What's left there once what was to be committed is: agreed to go (or to be brought, stashes), by its hash. */
  agreed?: { hash: string; stashes: boolean }
  /** The name here a ref there goes by, where its own was taken. */
  names: Record<string, string>
  /** What each branch brought here was brought at: moved on from there by the next run, and by it alone. */
  brought: Record<string, string>
}

export type Vm = {
  inventory(): Promise<Inventory>
  handOver(plan: HandOver): Promise<void>
  /** Where git reaches a repository there. */
  url(dir: string): string
}

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** The print of what's there: its refs, worktrees and stashes by commit, its files not committed by their contents. */
export const printOf = (inventory: Inventory) => sha(inventory.repos.map(({ pushed: _, ...repo }) => repo))

const looseOf = (inventory: Inventory) => inventory.repos.flatMap((repo) => [
  ...repo.trees.flatMap((tree) => tree.files.map((file) => ({ repo, tree, file }))),
  ...repo.stashes.map((stash) => ({ repo, stash })),
])
const hashOf = (inventory: Inventory) => sha(looseOf(inventory).map((x) => 'file' in x ? [x.repo.dir, x.tree.path, x.file] : [x.repo.dir, x.stash]))
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const SHOWN = 100
const ROUNDS = 5
const ZERO = '0'.repeat(40)

export async function bringHome(vm: Vm, git: Git, options: {
  id: string
  /** Whose machine it is: a thread's (its title), or kept (its name). */
  title: string
  kept: boolean
  places: Place[]
  remembered: Remembered
  save(remembered: Remembered): Promise<void>
}, job: JobHandle): Promise<Brought> {
  const { places, remembered } = options
  const placeOf = (dir: string) => places.find((p) => p.dir === dir)!
  const keep = (label: string) => ({ id: 'cancel', label, cancel: true as const })

  for (let round = 0; round < ROUNDS; round++) {
    job.step(round ? 'Looking at it again: something changed there' : 'Looking at what’s there')
    let now = await vm.inventory()
    job.signal.throwIfAborted()

    const missing = now.repos.filter((r) => r.missing)
    if (missing.length) {
      await job.ask({
        id: `missing:${missing.map((r) => r.dir).join(':')}`, title: `${missing.map((r) => `~/${r.dir}`).join(', ')} isn’t there any more`, detail: 'Whatever was only in it is gone already.', dialog: true,
        choices: [keep('Cancel'), { id: 'go', label: options.kept ? 'Delete the VM' : 'Archive', style: 'danger' }],
      })
    }

    // What isn't committed: asked about by what's in it, so an answer holds for no other contents.
    const loose = looseOf(now)
    let stashes = false
    if (loose.length) {
      const agreed = remembered.agreed?.hash === hashOf(now) ? remembered.agreed : undefined
      if (agreed) stashes = agreed.stashes
      else if (await job.ask(question(loose, hashOf(now), options.kept)) === 'commit') {
        stashes = true
        job.step('Committing what isn’t committed')
        await vm.handOver({
          message: `Work in progress: ${options.title}`, out: [],
          commit: now.repos.flatMap((repo) => repo.trees.flatMap((tree) => {
            const files = tree.files.filter((f) => !f.stuck)
            // Staged as it is, it's committed from there: there's nothing to add.
            return files.length ? [{ path: tree.path, add: files.filter((f) => f.state[1] !== '.').map((f) => f.path) }] : []
          })),
        })
        const after = await vm.inventory()
        if (!onlyCommitted(now, after)) continue
        now = after
        remembered.agreed = { hash: hashOf(now), stashes }
        await options.save(remembered)
      }
    }

    // Commits that are on no branch there: a worktree's with none out, a stash's.
    const tips = (repo: Repo) => [...new Set([
      ...repo.trees.flatMap((t) => t.head && !t.branch ? [t.head] : []),
      ...(stashes ? repo.stashes.map((s) => s.commit) : []),
    ])]
    const commits = new Map<string, string[]>()
    const brought: { place: Place; branch: string; commit: string; own: boolean }[] = []
    if (now.repos.some((r) => tips(r).length)) await vm.handOver({ message: '', commit: [], out: now.repos.filter((r) => !r.missing).map((r) => ({ dir: r.dir, commits: tips(r) })) })
    for (const repo of now.repos) {
      if (repo.missing) continue
      const place = placeOf(repo.dir)
      const all = [...new Set([...repo.refs.flatMap((r) => r.commit ? [r.commit] : []), ...repo.trees.flatMap((t) => t.head ? [t.head] : []), ...tips(repo)])]
      if (!place.checkout) {
        await nowhere(repo, place, tips(repo))
        continue
      }
      job.step(now.repos.length > 1 ? `Bringing ${place.name}’s branches to this computer` : 'Bringing its branches to this computer')
      brought.push(...await fetchAll(repo, place, tips(repo)))
      for (const commit of all) {
        if (!await reachable(place.checkout, commit)) throw new Error(`commit ${commit.slice(0, 7)} of ${place.name} didn’t come to ${place.checkout}`)
      }
      commits.set(place.checkout, [...commits.get(place.checkout) ?? [], ...all])
    }

    // Again, last: what was asked about and brought is what's there, or it starts over.
    const last = await vm.inventory()
    if (printOf(last) !== printOf(now)) continue
    const main = places[0]
    return {
      print: printOf(last), checkouts: [...commits].map(([checkout, commits]) => ({ checkout, commits })),
      ended: await endedOf(brought, main),
    }
  }
  throw new Error('what’s there keeps changing')

  /** A repository with no checkout here to take what it has: what no remote of its own has either is asked about. */
  async function nowhere(repo: Repo, place: Place, tips: string[]) {
    const lost = [
      ...repo.refs.filter((r) => !r.commit || (!repo.pushed?.includes(r.commit) && r.commit !== place.from)).map((r) => ({ name: r.name.replace(/^refs\/(heads|tags)\//, ''), at: r.object })),
      ...tips.filter((t) => !repo.pushed?.includes(t)).map((t) => ({ name: t.slice(0, 7), at: t })),
    ]
    if (!lost.length) return
    await job.ask({
      id: `nowhere:${repo.dir}:${sha(lost)}`, title: `${lost.length === 1 ? 'This branch has' : 'These branches have'} nowhere to go here`,
      detail: `${place.name} has no checkout on this computer. ${lost.length === 1 ? 'It’s' : 'They’re'} deleted with the VM.`, items: lost.map((l) => l.name), dialog: true,
      choices: [keep('Cancel'), { id: 'delete', label: lost.length === 1 ? 'Delete it' : 'Delete them', style: 'danger' }],
    })
  }

  async function reachable(checkout: string, commit: string) {
    return Boolean(await git.run(checkout, ['for-each-ref', '--count=1', '--contains', commit, 'refs/heads', 'refs/tags']).catch(() => ''))
  }

  /** Its commits fetched, then each branch and tag there that isn't reachable here given one here. */
  async function fetchAll(repo: Repo, place: Place, tips: string[]) {
    const checkout = place.checkout!
    const space = `refs/superego/brought/${options.id}`
    const refOf = (name: string) => git.run(checkout, ['rev-parse', '--quiet', '--verify', name]).catch(() => undefined)
    const clear = async () => {
      for (const ref of (await git.run(checkout, ['for-each-ref', '--format=%(refname)', space])).split('\n').filter(Boolean)) await git.run(checkout, ['update-ref', '-d', ref])
    }
    await clear()
    const done: { place: Place; branch: string; commit: string; own: boolean }[] = []
    try {
      const other = repo.refs.filter((r) => !/^refs\/(heads|tags)\//.test(r.name))
      await git.run(checkout, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', vm.url(repo.dir), ...[
        `refs/heads/*:${space}/heads/*`, `refs/tags/*:${space}/tags/*`, ...(tips.length ? [`refs/superego/out/*:${space}/out/*`] : []),
        ...other.map((r) => `${r.name}:${space}/other/${r.name.slice('refs/'.length)}`),
      ].map((spec) => `+${spec}`)])
      const short = (r: Ref) => r.name.replace(/^refs\/(heads|tags)\//, '')
      const stem = place.own ?? place.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      for (const tag of repo.refs.filter((r) => r.name.startsWith('refs/tags/'))) {
        const here = await refOf(tag.name)
        if (here === tag.object || (here && tag.commit && await reachable(checkout, tag.commit))) continue
        if (!here) await git.run(checkout, ['update-ref', tag.name, tag.object, ZERO])
        // Another tag of its name here: its commit is kept by a branch.
        else if (tag.commit) await put(tag.name, `${stem}-${short(tag)}`, tag.commit, false)
        else throw new Error(`tag ${short(tag)} is another here`)
      }
      const branches = repo.refs.filter((r) => r.name.startsWith('refs/heads/')).sort((a, b) => Number(short(b) === place.own) - Number(short(a) === place.own))
      for (const b of branches) await put(b.name, short(b), b.commit!, short(b) === place.own)
      const stashed = new Set(repo.stashes.map((s) => s.commit))
      for (const [i, tip] of tips.entries()) await put(tip, `${stem}-${stashed.has(tip) ? `stash-${i + 1}` : tip.slice(0, 7)}`, tip, false)
      for (const r of other) if (r.commit) await put(r.name, `${stem}-${r.name.slice('refs/'.length).replace(/\//g, '-')}`, r.commit, false)
    } finally {
      await clear()
    }
    return done

    /** `commit` on a branch here: `wanted`, or, where that's taken by other commits, the name the user picks. */
    async function put(ref: string, wanted: string, commit: string, own: boolean) {
      const key = `${repo.dir}:${ref}`
      const mine = `${checkout}:`
      // Here already, unless it's what an earlier run brought (said in how it ended).
      if (await reachable(checkout, commit)) {
        const name = remembered.names[key] ?? wanted
        if (remembered.brought[mine + name] === commit && await refOf(`refs/heads/${name}`) === commit) done.push({ place, branch: name, commit, own })
        return
      }
      for (let name = remembered.names[key] ?? wanted; ;) {
        const here = await refOf(`refs/heads/${name}`)
        const moves = here !== undefined && remembered.brought[mine + name] === here
          && await git.run(checkout, ['merge-base', '--is-ancestor', here, commit]).then(() => true, () => false)
          && !(await git.run(checkout, ['worktree', 'list', '--porcelain'])).split('\n').includes(`branch refs/heads/${name}`)
        if (here === undefined || moves) {
          const made = await git.run(checkout, ['update-ref', `refs/heads/${name}`, commit, here ?? ZERO]).then(() => true, () => false)
          if (made) {
            remembered.names[key] = name
            remembered.brought[mine + name] = commit
            await options.save(remembered)
            done.push({ place, branch: name, commit, own })
            return
          }
        }
        const other = await free(name)
        await job.ask({
          id: `name:${key}:${name}:${commit}`, title: `Not ${options.kept ? 'deleted' : 'archived'}: ${name} is already a branch here, with other commits`, detail: 'The VM is kept.', failed: true,
          choices: [{ id: 'other', label: `Bring it as ${other}`, style: 'primary' }, keep('Keep working')],
        })
        name = remembered.names[key] = other
      }
    }

    /** `name-2`, or the first after it that's free; flat where a branch is in the way of a folder of its name. */
    async function free(name: string) {
      const all = (await git.run(checkout, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n')
      const clashes = (n: string) => all.some((b) => b === n || b.startsWith(`${n}/`) || n.startsWith(`${b}/`))
      const stem = all.some((b) => name.startsWith(`${b}/`)) ? name.replace(/\//g, '-') : name
      for (let n = stem === name ? 2 : 1; ; n++) { const next = n === 1 ? stem : `${stem}-${n}`; if (!clashes(next)) return next }
    }
  }

  /** How its thread ends: which branch is here, how many commits, and where a thread to go on with it starts. */
  async function endedOf(brought: { place: Place; branch: string; commit: string; own: boolean }[], main: Place | undefined): Promise<Brought['ended']> {
    const first = brought.find((b) => b.own && b.place === main) ?? brought[0]
    const rest = brought.filter((b) => b !== first)
    const at = first?.place.checkout ?? main?.checkout
    if (!first) return { title: 'No commits to bring to this computer', ...(at ? { next: { cwd: at } } : {}) }
    const count = first.place.from ? Number(await git.run(first.place.checkout!, ['rev-list', '--count', first.commit, `^${first.place.from}`]).catch(() => '0')) : 0
    return {
      title: `${first.branch} is on this computer`,
      detail: [count ? `${plural(count, 'commit')}.` : '', rest.length ? `Here too: ${rest.map((b) => b.branch).join(', ')}.` : ''].filter(Boolean).join(' '),
      next: { cwd: at!, options: { worktrees: { base: first.branch } } },
    }
  }
}

/** Whether all that changed between two inventories is what was to be committed: on what each worktree had out, and all of it. */
function onlyCommitted(before: Inventory, after: Inventory) {
  const expected = structuredClone(before)
  for (const [i, repo] of expected.repos.entries()) {
    for (const [j, tree] of repo.trees.entries()) {
      const to = after.repos[i]?.trees[j]
      if (!to || !tree.files.some((f) => !f.stuck)) continue
      tree.files = tree.files.filter((f) => f.stuck)
      tree.head = to.head
      const ref = repo.refs.find((r) => r.name === tree.branch)
      if (ref) ref.object = ref.commit = to.head!
      // A branch with no commit until now has one.
      else if (tree.branch) { const made = after.repos[i]!.refs.findIndex((r) => r.name === tree.branch); if (made >= 0) repo.refs.splice(made, 0, after.repos[i]!.refs[made]!) }
    }
  }
  return printOf(expected) === printOf(after)
}

function question(loose: ReturnType<typeof looseOf>, hash: string, kept: boolean): JobQuestion {
  const doing = kept ? 'deleting' : 'archiving'
  const trees = new Set(loose.map((x) => 'file' in x ? x.tree.path : x.repo.dir))
  const nameOf = (x: (typeof loose)[number]) => 'file' in x ? `${trees.size > 1 ? `${x.tree.path.split('/').pop()}/` : ''}${x.file.path}` : `Stash: ${x.stash.title}`
  const names = loose.map(nameOf)
  const stuck = loose.flatMap((x) => 'file' in x && x.file.stuck ? [nameOf(x)] : [])
  const can = loose.length - stuck.length
  const files = loose.every((x) => 'file' in x)
  return {
    id: `files:${hash}`, dialog: true,
    title: can ? `Commit ${files ? plural(can, 'file') : plural(can, 'change')} before ${doing}?` : `${plural(stuck.length, 'thing')} here can’t be committed`,
    detail: `Anything not committed is deleted with the VM.${stuck.length && can ? ` That goes for ${stuck.join(', ')} whichever you pick: ${stuck.length === 1 ? 'it’s a repository of its own' : 'they’re repositories of their own'}.` : ''}`,
    items: names.length > SHOWN ? [...names.slice(0, SHOWN), `and ${names.length - SHOWN} more`] : names,
    choices: [
      { id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: names.length === 1 ? 'Delete it' : 'Delete them', style: 'danger' },
      ...(can ? [{ id: 'commit', label: kept ? 'Commit and delete' : 'Commit and archive', style: 'primary' as const }] : []),
    ],
  }
}
