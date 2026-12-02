// A page captured into a picture, off-screen: headless Chrome (or Chromium, Brave, Edge) run once per capture with
// `--screenshot`, in a profile folder of its own that's removed after. Superego gives a profile's daemon half no way to
// take a still of a URL (the Browser pane's pages are bundled extensions' only, and need a pane open), so this is the
// stand-in; `STUDIO_CHROME` names another browser.
import { access, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnGroup } from 'superego'
import type { Scheme, Viewport } from './shared.ts'

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
]

let found: Promise<string | undefined> | undefined

/** The browser to capture with, looked for once. */
export function findBrowser(): Promise<string | undefined> {
  const named = process.env.STUDIO_CHROME
  if (named) return Promise.resolve(named)
  found ??= (async () => {
    for (const path of CANDIDATES) if (await access(path).then(() => true, () => false)) return path
    return undefined
  })()
  return found
}

export type Capture = (request: { url: string; viewport: Viewport; scheme: Scheme; out: string; signal?: AbortSignal }) => Promise<void>

/** How long a page has to load and be drawn. */
const TIMEOUT = 30_000

/** Capture `url` at `viewport` into `out` (a PNG). Throws saying why it couldn't. */
export const captureWithChrome: Capture = async ({ url, viewport, scheme, out, signal }) => {
  const browser = await findBrowser()
  if (!browser) throw new Error('No Chrome, Chromium, Brave or Edge here to capture pages with (STUDIO_CHROME names one).')
  const profile = await mkdtemp(join(tmpdir(), 'studio-chrome-'))
  try {
    const args = [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
      '--mute-audio', `--user-data-dir=${profile}`, `--window-size=${viewport.width},${viewport.height}`,
      '--force-device-scale-factor=1', ...(scheme === 'dark' ? ['--force-dark-mode', '--blink-settings=preferredColorScheme=0'] : []),
      `--screenshot=${out}`, url,
    ]
    const timeout = AbortSignal.timeout(TIMEOUT)
    const group = spawnGroup(browser, args, { stdio: 'ignore', signal: signal ? AbortSignal.any([signal, timeout]) : timeout, grace: 1000 })
    const { code, stopped } = await group.exited
    if (stopped) throw new Error(timeout.aborted ? `${url} took over ${TIMEOUT / 1000}s to load.` : 'Stopped.')
    const made = await stat(out).then((s) => s.size > 0, () => false)
    if (!made) throw new Error(`Couldn't capture ${url} (the browser exited ${code}).`)
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => {})
  }
}
