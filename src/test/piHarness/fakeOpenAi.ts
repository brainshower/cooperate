import { createServer } from 'node:http'

/** Loopback-only OpenAI fixture: model discovery, JSON errors and streaming completions. */
export async function startFakeOpenAi(errorBody?: string) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      // Callers configure their chat models directly. The fixture advertises no additional models.
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ object: 'list', data: [] }))
      return
    }
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ url: request.url ?? '', body: JSON.parse(body) })
    if (errorBody) {
      response.writeHead(403, { 'Content-Type': 'application/json' })
      response.end(errorBody)
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const base = { id: 'chatcmpl-offline', object: 'chat.completion.chunk', created: 1, model: 'offline-model' }
    for (const choice of [
      { index: 0, delta: { role: 'assistant', content: 'custom provider works' }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: 'stop' },
    ]) response.write(`data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No fake HTTP address')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections()
      server.close((error) => error ? reject(error) : resolve())
    }),
  }
}
