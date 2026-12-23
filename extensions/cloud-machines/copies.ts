// What of the user's own setup goes to a new VM, each only once they turn it on: their global instructions, this
// computer's, their skills and their profiles. Plain files under those folders and nothing else: a link isn't followed
// (it may lead anywhere), and what looks like a credential stays here, by its name or by what's in it. Read into one
// archive, written to the Box after its templates were saved, so no snapshot ever has it.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

export type Copied = { id: 'instructions' | 'skills' | 'profiles' | 'local'; from: string; to: string }

/** The most that's copied, in all: past it, nothing is, saying so. */
const MOST = 100 * 1024 * 1024
/** Never copied, wherever they are: made anew there, or too big, or git's. */
const SKIP = new Set(['node_modules', '.git', '.DS_Store', '__pycache__', '.venv'])
const CREDENTIAL_NAME = /^(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|\.pgpass|id_(rsa|dsa|ecdsa|ed25519).*|.*\.(pem|key|p12|pfx|keystore|jks|kdbx|sqlite3?|db)|auth\.json|(client[-_])?secrets?(\..*)?|credentials?(\..*)?|tokens?(\.(json|txt|ya?ml|toml))?)$/i
/** An example of one, or a page about them, says what goes in it, not what does. */
const NOT_ONE = /\.(example|sample|template|mdx?)$/i
const CREDENTIAL_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(sk-(ant|or|proj)-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abpr]-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16}|cbk_[A-Za-z0-9]{20,})/

export type Gathered = {
  files: { to: string; bytes: Buffer; executable: boolean }[]
  /** Left here, by their paths: links, and what may be a credential. */
  links: string[]
  credentials: string[]
}

/** The files at `from` (one, or a folder's), each with where it goes. Nothing there: none. */
export async function gather(copied: Copied[]): Promise<Gathered> {
  const found: Gathered = { files: [], links: [], credentials: [] }
  let size = 0
  const take = async (from: string, to: string, name: string): Promise<void> => {
    const s = await lstat(from).catch(() => undefined)
    if (!s || SKIP.has(name)) return
    if (s.isSymbolicLink()) { found.links.push(from); return }
    if (s.isDirectory()) {
      for (const entry of (await readdir(from)).sort()) await take(join(from, entry), `${to}/${entry}`, entry)
      return
    }
    if (!s.isFile()) return
    if (CREDENTIAL_NAME.test(name) && !NOT_ONE.test(name)) { found.credentials.push(from); return }
    size += s.size
    if (size > MOST) throw new Error(`there’s more than ${MOST / 1024 / 1024} MB of it`)
    // Not through a link put in its place since.
    const file = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const bytes = await file.readFile()
      if (CREDENTIAL_TEXT.test(bytes.toString('latin1'))) { found.credentials.push(from); return }
      found.files.push({ to, bytes, executable: Boolean(s.mode & 0o100) })
    } finally { await file.close() }
  }
  for (const { from, to } of copied) await take(from, to, from.split('/').pop()!)
  return found
}

/** The files as one archive, each at its place from home; made in `dir`, a folder of the extension's own. */
export async function archiveOf(files: Gathered['files'], dir: string): Promise<Buffer> {
  await mkdir(dir, { recursive: true })
  const stage = await mkdtemp(join(dir, 'copies-'))
  try {
    for (const { to, bytes, executable } of files) {
      const path = join(stage, to)
      await mkdir(join(path, '..'), { recursive: true })
      await writeFile(path, bytes, { mode: executable ? 0o755 : 0o644 })
    }
    // No macOS extras (its `._` files): a Mac's tar adds them unless it's told.
    const { stdout } = await promisify(execFile)('tar', ['-czf', '-', '-C', stage, '.'], { encoding: 'buffer', maxBuffer: 2 * MOST, env: { ...process.env, COPYFILE_DISABLE: '1' } })
    return stdout
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/** What each would copy, for Settings: how many things there are, and their names. */
export async function describe(skills: string): Promise<{ skills: number; links: number }> {
  const entries = await readdir(skills, { withFileTypes: true }).catch(() => [])
  return { skills: entries.filter((e) => e.isDirectory()).length, links: entries.filter((e) => e.isSymbolicLink()).length }
}
