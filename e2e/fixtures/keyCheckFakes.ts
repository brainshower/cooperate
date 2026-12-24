import http from 'node:http'

/** How the fake answers a service's check: an HTTP status, a dropped connection, no answer ever, or no answer until `release`. */
export type KeyCheckOutcome = number | 'drop' | 'hang' | 'hold'

/**
 * A local stand-in for every company's key check (CATE_E2E_KEY_CHECK_ENDPOINT). Each request is
 * `/<service id>`; `calls` records the ids in order. `'hold'` keeps the response open: `held(id)`
 * counts the held checks the app is still waiting on (a check the app hung up on drops out), and
 * `release(id, status)` answers them, returning how many answers went out.
 */
export async function keyCheckFake() {
  const outcomes = new Map<string, KeyCheckOutcome>()
  const calls: string[] = []
  const holding = new Map<string, Set<http.ServerResponse>>()
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer((request,response) => {
    const id = decodeURIComponent((request.url ?? '').slice(1))
    calls.push(id)
    const outcome = outcomes.get(id) ?? 200
    if (outcome === 'hang') return
    if (outcome === 'drop') { request.socket.destroy(); return }
    if (outcome === 'hold') {
      const held = holding.get(id) ?? new Set<http.ServerResponse>()
      holding.set(id, held)
      held.add(response)
      // Before an answer, 'close' means the app hung up (an aborted check).
      response.on('close', () => held.delete(response))
      return
    }
    response.writeHead(outcome,{ 'content-type':'application/json' }); response.end('{}')
  })
  server.on('connection',socket => { sockets.add(socket); socket.on('close',() => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve))
  return {
    endpoint:`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`,
    calls,
    set: (id: string, outcome: KeyCheckOutcome) => outcomes.set(id,outcome),
    held: (id: string) => holding.get(id)?.size ?? 0,
    release: (id: string, status: number) => {
      const held = [...holding.get(id) ?? []]
      holding.delete(id)
      for (const response of held) { response.writeHead(status,{ 'content-type':'application/json' }); response.end('{}') }
      return held.length
    },
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve())) },
  }
}
