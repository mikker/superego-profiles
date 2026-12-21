// A stand-in for Firecrawl's API on localhost: each request recorded (method, path, auth, body), each answered by the
// test's handler, so no test spends credits or needs the network.
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Seen = { method: string; path: string; auth?: string; body?: Record<string, unknown> }
export type Reply = { status?: number; body: unknown }
export type Handler = (request: Seen) => Reply | Promise<Reply>

const read = (request: IncomingMessage) => new Promise<string>((resolve) => {
  let text = ''
  request.on('data', (chunk) => { text += chunk })
  request.on('end', () => resolve(text))
})

export async function fakeFirecrawl(handler: Handler) {
  const seen: Seen[] = []
  const server = createServer(async (request, response) => {
    const text = await read(request)
    const one: Seen = {
      method: request.method ?? 'GET', path: request.url ?? '/',
      ...(request.headers.authorization ? { auth: request.headers.authorization } : {}),
      ...(text ? { body: JSON.parse(text) } : {}),
    }
    seen.push(one)
    const reply = await handler(one)
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply.body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { base, seen, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
