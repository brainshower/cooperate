import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, type CallToolRequest, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'

interface FakeHttpOptions {
  resources?: { uri: string; name: string }[]
  port?: number
  tools?: Tool[]
  onCall?: (server: Server, input: CallToolRequest['params'], requestId: string | number) => Promise<CallToolResult>
  handleExtra?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>
}
export async function startFakeHttpMcp(options: FakeHttpOptions = {}) {
  let connections = 0
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const sessions = new Map<string, StreamableHTTPServerTransport>()

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
    if (await options.handleExtra?.(req, res, url)) return
    const id = req.headers['mcp-session-id']
    const existing = typeof id === 'string' ? sessions.get(id) : undefined
    if (existing) {
      await existing.handleRequest(req, res)
      return
    }
    if (req.method !== 'POST' || id) {
      res.writeHead(id ? 404 : 405).end()
      return
    }
    const server = new Server({ name: 'sample-tools', version: '1' }, { capabilities: { tools: {}, ...(options.resources && { resources: {} }) } })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      enableJsonResponse: !options.onCall,
      onsessioninitialized(sessionId) {
        connections++
        sessions.set(sessionId, transport)
      },
      onsessionclosed: sessionId => { sessions.delete(sessionId) },
    })
    if (options.resources) server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: options.resources! }))
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: options.tools ?? [{ name: 'read_sample', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
    }))
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const args = request.params.arguments ?? {}
      calls.push({ name: request.params.name, args })
      if (options.onCall) return await options.onCall(server, request.params, extra.requestId)
      return { content: [{ type: 'text', text: JSON.stringify(args) }] }
    })
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }

  const listener = createServer((req, res) => {
    void handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500).end() })
  })
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(options.port ?? 0, '127.0.0.1', resolve)
  })
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Fake MCP server did not bind')
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    get connections() { return connections },
    async close() {
      await Promise.all([...sessions.values()].map(transport => transport.close()))
      listener.closeAllConnections()
      await new Promise<void>(resolve => listener.close(() => resolve()))
    },
  }
}
