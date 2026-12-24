// What a VM has, brought home before it's deleted. An inventory of it is taken there (box/inventory.py: every ref,
// worktree, stash and file not committed); the user is asked about what isn't committed, which is committed there or
// goes with the VM; every commit is fetched into branches and tags of the checkout here, a name taken here by other
// commits asked about; and the inventory is taken again: whatever isn't as this left it starts it over. Its print is what
// was agreed to and brought. Nothing here deletes anything.
//
// The rule throughout: what isn't certainly kept (nowhere here takes it, it can't be committed) is asked about, by what's
// in it, never decided for the user; and nothing found is taken for what this did because it looks like it.
//
// It may be run again from its top at any point (a question's answer comes to another run of it), so it takes up what's
// done from the VM and the checkout as they are, and from what it wrote down (`Remembered`).
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Brought, JobHandle, JobQuestion } from 'superego'
import type { Git } from './local.ts'

/** `stuck`: it can't be committed from there, and why. */
type LooseFile = { path: string; state: string; index: string; hash: string; stuck?: 'repository' | 'conflict' | 'special' | 'hidden' }
/** `pending`: commits only a merge or a rebase half done there has. */
type Tree = { path: string; head: string | null; branch: string | null; pending: string[]; files: LooseFile[] }
type Ref = { name: string; object: string; commit: string | null }
type Repo = { dir: string; missing?: true; refs: Ref[]; trees: Tree[]; stashes: { commit: string; title: string }[]; large: string[] }
/** `projects`, `plain`: every project there, and those of their folders that are no repository; only asked for of a kept one. */
export type Inventory = { repos: Repo[]; projects?: { id: string; name: string; paths: string[] }[]; plain?: string[] }

/** A repository there: `checkout`, the folder here that takes its commits, if there is one; `own`, its thread's branch. */
export type Place = { dir: string; name: string; checkout?: string; own?: string; from?: string }

export type HandOver = { message: string; staged: string; commit: Tree[]; out: { dir: string; commits: string[] }[] }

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
  /** The commit each worktree named is at after; or that one wasn't as it was said to be, and nothing's to be made of the rest. */
  handOver(plan: HandOver): Promise<{ made: Record<string, string | null> } | { changed: string }>
  /** Where git reaches a repository there. */
  url(dir: string): string
}

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
/** The print of what's there: its projects, its refs, worktrees and stashes by commit, its files not committed by their contents. */
export const printOf = (inventory: Inventory) => sha(inventory)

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
  /** What each repository there is, and the checkout here that takes what it has: the machine's own first. */
  placeOf(dir: string, inventory: Inventory): Promise<Place>
  remembered: Remembered
  save(remembered: Remembered): Promise<void>
}, job: JobHandle): Promise<Brought> {
  const { remembered } = options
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
    if (now.plain?.length) {
      await job.ask({
        id: `plain:${sha(now.plain)}`, title: `${now.plain.length === 1 ? 'A project isn’t' : `${now.plain.length} projects aren’t`} in git`, detail: `What’s in ${now.plain.length === 1 ? 'it' : 'them'} is deleted with the VM.`, items: now.plain.map((dir) => dir === '.' ? '~' : dir.startsWith('/') ? dir : `~/${dir}`), dialog: true,
        choices: [keep('Cancel'), { id: 'delete', label: now.plain.length === 1 ? 'Delete it' : 'Delete them', style: 'danger' }],
      })
    }
    if (loose.length) {
      const agreed = remembered.agreed?.hash === hashOf(now) ? remembered.agreed : undefined
      if (agreed) stashes = agreed.stashes
      else if (await job.ask(question(loose, hashOf(now), options.kept)) === 'commit') {
        stashes = true
        job.step('Committing what isn’t committed')
        const made = await vm.handOver({
          message: `Work in progress: ${options.title}`, staged: `Work in progress, staged: ${options.title}`, out: [],
          commit: now.repos.flatMap((repo) => repo.trees.filter((tree) => tree.files.some((f) => !f.stuck))),
        })
        const after = await vm.inventory()
        // As agreed to, with those commits and nothing else: else it's looked at, and asked about, anew.
        if ('changed' in made || printOf(after) !== printOf(committed(now, made.made))) continue
        now = after
        remembered.agreed = { hash: hashOf(now), stashes }
        await options.save(remembered)
      }
    }

    // Commits that are on no branch there: a worktree's with none out, a stash's, one a merge half done has.
    const tips = (repo: Repo) => [...new Set([
      ...repo.trees.flatMap((t) => [...(t.head && !t.branch ? [t.head] : []), ...t.pending]),
      ...(stashes ? repo.stashes.map((s) => s.commit) : []),
    ])]
    const commits = new Map<string, string[]>()
    const brought: { place: Place; branch: string; commit: string; own: boolean }[] = []
    const places = new Map<string, Place>()
    for (const repo of now.repos) places.set(repo.dir, await options.placeOf(repo.dir, now))
    if (now.repos.some((r) => tips(r).length)) await vm.handOver({ message: '', staged: '', commit: [], out: now.repos.filter((r) => !r.missing).map((r) => ({ dir: r.dir, commits: tips(r) })) })
    for (const repo of now.repos) {
      if (repo.missing) continue
      const place = places.get(repo.dir)!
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
      await largeFiles(repo, place)
      commits.set(place.checkout, [...commits.get(place.checkout) ?? [], ...all])
    }

    // Again, last: what was asked about and brought is what's there, or it starts over.
    const last = await vm.inventory()
    if (printOf(last) !== printOf(now)) continue
    const main = [...places.values()][0]
    return {
      print: printOf(last), checkouts: [...commits].map(([checkout, commits]) => ({ checkout, commits })),
      ended: await endedOf(brought, main),
    }
  }
  throw new Error('what’s there keeps changing')

  /**
   * A repository with no checkout here to take what it has: all of it is asked about. That it once came from here, or that
   * a remote had it when last asked, is no proof anyone has it now.
   */
  async function nowhere(repo: Repo, place: Place, tips: string[]) {
    const lost = [
      ...repo.refs.map((r) => ({ name: r.name.replace(/^refs\/(heads|tags)\//, ''), at: r.object })),
      ...tips.map((t) => ({ name: t.slice(0, 7), at: t })),
    ]
    if (!lost.length) return
    await job.ask({
      id: `nowhere:${repo.dir}:${sha(lost)}`, title: `${lost.length === 1 ? 'This branch has' : 'These branches have'} nowhere to go here`,
      detail: `${place.name} has no checkout on this computer. ${lost.length === 1 ? 'It’s' : 'They’re'} deleted with the VM.`, items: lost.map((l) => l.name), dialog: true,
      choices: [keep('Cancel'), { id: 'delete', label: lost.length === 1 ? 'Delete it' : 'Delete them', style: 'danger' }],
    })
  }

  /** What git LFS keeps there and not here: a branch brought home names it, and hasn't got it. */
  async function largeFiles(repo: Repo, place: Place) {
    if (!repo.large.length) return
    const common = await git.run(place.checkout!, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    const lost = repo.large.filter((name) => !existsSync(join(common, 'lfs', 'objects', name.slice(0, 2), name.slice(2, 4), name)))
    if (!lost.length) return
    await job.ask({
      id: `large:${repo.dir}:${sha(lost)}`, title: `${plural(lost.length, 'large file')} (git LFS) can’t be brought to this computer`, dialog: true,
      detail: `A branch says which, not what’s in ${lost.length === 1 ? 'it' : 'them'}. Unless ${lost.length === 1 ? 'it was' : 'they were'} pushed with git lfs push, ${lost.length === 1 ? 'it goes' : 'they go'} with the VM.`,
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
        else await noCommit(tag)
      }
      const branches = repo.refs.filter((r) => r.name.startsWith('refs/heads/')).sort((a, b) => Number(short(b) === place.own) - Number(short(a) === place.own))
      for (const b of branches) await put(b.name, short(b), b.commit!, short(b) === place.own)
      const stashed = new Set(repo.stashes.map((s) => s.commit))
      for (const [i, tip] of tips.entries()) await put(tip, `${stem}-${stashed.has(tip) ? `stash-${i + 1}` : tip.slice(0, 7)}`, tip, false)
      for (const r of other) if (r.commit) await put(r.name, `${stem}-${r.name.slice('refs/'.length).replace(/\//g, '-')}`, r.commit, false)
        else await noCommit(r)
    } finally {
      await clear()
    }
    return done

    /** A ref that names no commit, so no branch here can hold it. */
    async function noCommit(ref: Ref) {
      await job.ask({
        id: `ref:${repo.dir}:${ref.name}:${ref.object}`, title: `${ref.name} can’t be brought to this computer`, detail: 'It isn’t a commit. It’s deleted with the VM.', dialog: true,
        choices: [keep('Cancel'), { id: 'delete', label: 'Delete it', style: 'danger' }],
      })
    }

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
          // The name offered is in it: agreeing to one is agreeing to no other.
          id: `name:${key}:${name}:${other}:${commit}`, title: `Not ${options.kept ? 'deleted' : 'archived'}: ${name} is already a branch here, with other commits`, detail: 'The VM is kept.', failed: true,
          choices: [{ id: 'other', label: `Bring it as ${other}`, style: 'primary' }, keep(options.kept ? 'Keep it' : 'Keep working')],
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

/** What there'd be once what was agreed to is committed, each worktree at the commit it was said to be left at. */
function committed(before: Inventory, made: Record<string, string | null>): Inventory {
  const expected = structuredClone(before)
  for (const repo of expected.repos) for (const tree of repo.trees) {
    if (!(tree.path in made)) continue
    const head = made[tree.path]!
    tree.files = tree.files.filter((f) => f.stuck)
    tree.head = head
    const ref = repo.refs.find((r) => r.name === tree.branch)
    if (ref) ref.object = ref.commit = head
    // A branch with no commit until now has one, in its place among them.
    else if (tree.branch) repo.refs = [...repo.refs, { name: tree.branch, object: head, commit: head }].sort((a, b) => a.name < b.name ? -1 : 1)
  }
  return expected
}

/** Why something can't be committed from there, said of one and of several. */
const STUCK: Record<NonNullable<LooseFile['stuck']>, string> = {
  repository: 'a repository of its own with work of its own', conflict: 'in a merge with conflicts', special: 'no ordinary file', hidden: 'changed where git was told not to look',
}

function question(loose: ReturnType<typeof looseOf>, hash: string, kept: boolean): JobQuestion {
  const doing = kept ? 'deleting' : 'archiving'
  const trees = new Set(loose.map((x) => 'file' in x ? x.tree.path : x.repo.dir))
  const nameOf = (x: (typeof loose)[number]) => 'file' in x ? `${trees.size > 1 ? `${x.tree.path.split('/').pop()}/` : ''}${x.file.path}` : `Stash: ${x.stash.title}`
  const names = loose.map(nameOf)
  const stuck = loose.flatMap((x) => 'file' in x && x.file.stuck ? [`${nameOf(x)} (${STUCK[x.file.stuck]})`] : [])
  const can = loose.length - stuck.length
  const files = loose.every((x) => 'file' in x)
  return {
    id: `files:${hash}`, dialog: true,
    title: can ? `Commit ${files ? plural(can, 'file') : plural(can, 'change')} before ${doing}?` : `${plural(stuck.length, 'thing')} here can’t be committed`,
    detail: `Anything not committed is deleted with the VM.${stuck.length ? ` ${can ? 'Whichever you pick, that goes for' : 'That goes for'} ${stuck.slice(0, 5).join(', ')}${stuck.length > 5 ? ` and ${stuck.length - 5} more` : ''}.` : ''}`,
    items: names.length > SHOWN ? [...names.slice(0, SHOWN), `and ${names.length - SHOWN} more`] : names,
    choices: [
      { id: 'cancel', label: 'Cancel', cancel: true }, { id: 'delete', label: names.length === 1 ? 'Delete it' : 'Delete them', style: 'danger' },
      ...(can ? [{ id: 'commit', label: kept ? 'Commit and delete' : 'Commit and archive', style: 'primary' as const }] : []),
    ],
  }
}
