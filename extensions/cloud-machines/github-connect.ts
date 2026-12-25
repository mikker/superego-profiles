// Making a GitHub App of the user's, in their own account or an organization's: GitHub's manifest flow, from a page of this computer's own. The page (a loopback address
// nobody else can guess) sends the App's manifest to GitHub, where the user names it and confirms; GitHub sends the browser
// back here with a code, taken only with the `state` it was sent off with, and the code is exchanged for the App and its
// key. The address is there for as long as that takes, 15 minutes at most.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PERMISSIONS, type App, type GitHub } from './github-app.ts'

const FOR = 15 * 60_000
const HOMEPAGE = 'https://github.com/githubnext/superego'

const same = (a: string, b: string) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y) }
const escape = (text: string) => text.replace(/[&"<>']/g, (c) => `&#${c.charCodeAt(0)};`)

/** What GitHub is to make: private to its account, no webhook, no events. A name is unique on GitHub, and the user's to change there. */
export const manifestOf = (redirect: string) => ({
  name: `superego-vms-${randomBytes(3).toString('hex')}`, url: HOMEPAGE, redirect_url: redirect, public: false,
  description: 'Lets Superego’s cloud VMs push branches and open pull requests on the repositories it’s installed on.',
  default_permissions: PERMISSIONS, default_events: [],
})

/** Who may, said beforehand: GitHub shows one who can't a page not found, and sends nobody back. */
export const whoCan = (organization: string) => `Only ${organization}’s owners, and those they let manage all its GitHub Apps, can make one there.`

export type Connecting = { url: string; until: number; close(): void }

/** `organization`: made there, not in the account of whoever's signed in. `made`: keep the App and its key; a throw is said in the browser. `over`: the address is gone, however it ended. */
export async function connecting(github: GitHub, { organization, made, over, last = FOR }: { organization?: string; made(app: App, key: string): Promise<void>; over(error?: string): void; last?: number }): Promise<Connecting> {
  const page = randomBytes(24).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  let origin = ''
  /** Shown once: it holds the `state`, for one browser. */
  let shown = false
  let taken = false
  let closed = false

  const answer = (res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
    const nonce = randomBytes(12).toString('base64')
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', connection: 'close',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action ${github.hosts.web}; frame-ancestors 'none'; base-uri 'none'`, ...headers,
    })
    res.end(`<!doctype html><meta charset="utf-8"><title>Superego and GitHub</title><style nonce="${nonce}">body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem;color-scheme:light dark}button{font:inherit;padding:.4rem 1rem}</style>${body.replace('<script>', `<script nonce="${nonce}">`)}`)
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    // Another name for this address is a page elsewhere reaching in.
    if (req.headers.host !== origin.slice('http://'.length) || req.method !== 'GET') return answer(res, 403, '<p>Not here.</p>')
    if (url.pathname === `/${page}`) {
      if (shown) return answer(res, 410, '<p>This page was opened already. Start again from Superego’s Settings.</p>')
      shown = true
      return answer(res, 200, `<form method="post" action="${escape(github.newUrl(state, organization))}"><input type="hidden" name="manifest" value="${escape(JSON.stringify(manifestOf(`${origin}/made`)))}"><p>GitHub asks you next to confirm the App${organization ? `, in ${escape(organization)}. ${escape(whoCan(organization))} Others are shown a page not found` : ''}.</p><button>Go on to GitHub</button></form>${organization ? '' : '<script>document.forms[0].submit()</script>'}`)
    }
    if (url.pathname !== '/made') return answer(res, 404, '<p>Nothing here.</p>')
    // Sent by anyone else, it changes nothing: the one that's waited for may still come.
    if (!same(url.searchParams.get('state') ?? '', state)) return answer(res, 400, '<p>This isn’t the answer Superego waits for. Start again from its Settings.</p>')
    const code = url.searchParams.get('code')
    if (!code || taken) return answer(res, 400, '<p>That was answered already. See Superego’s Settings.</p>')
    taken = true
    void (async () => {
      try {
        const { app, key } = await github.convert(code)
        await made(app, key)
        // On to where it's put on repositories: it can do nothing until it is.
        answer(res, 303, '<p>Connected. Choose its repositories on GitHub.</p>', { location: github.installUrl(app) })
        end()
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        answer(res, 502, `<p>GitHub isn’t connected: ${escape(why)}</p><p>Start again from Superego’s Settings.</p>`)
        end(why)
      }
    })()
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const timer = setTimeout(() => end(`it wasn’t confirmed on GitHub in time${organization ? `. ${whoCan(organization)}` : ''}`), last)
  timer.unref?.()
  function end(error?: string) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    // What's being answered is, and then there's no one here.
    server.close()
    over(error)
  }
  return { url: `${origin}/${page}`, until: Date.now() + last, close: () => { end(); server.closeAllConnections() } }
}
