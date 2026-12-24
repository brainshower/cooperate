import { appendFileSync } from 'node:fs'
import process from 'node:process'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const [logFile, label, mode] = process.argv.slice(2)
appendFileSync(logFile, `${process.pid}\n`)
if (mode === 'no-initialize') {
  process.stdin.resume()
} else {
  const server = new Server({ name: 'sample-tools', version: '1' }, { capabilities: { tools: {} } })
  const siblingStarted = Promise.withResolvers()
  const questionAnswered = Promise.withResolvers()
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{
      name: 'read_sample',
      description: mode === 'echo-credential' ? process.env.SAMPLE_TOKEN : 'Read a sample',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    }],
  }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }) => {
    if (mode === 'exit-on-call') process.exit(1)
    if (mode === 'journal-exit-on-call') {
      process.stderr.write('Synthetic stdio failure. Bearer test-only-secret-token\n', () => process.exit(7))
      return await new Promise(() => {})
    }
    if (mode === 'elicitation') {
      if (params.arguments?.sibling) {
        siblingStarted.resolve()
        await questionAnswered.promise
        return { content: [{ type: 'text', text: 'sibling completed' }] }
      }
      if (params.arguments?.concurrent) await siblingStarted.promise
      try {
        // Stdio does not serialize the SDK transport's related request ID.
        const answer = await server.elicitInput({
          message: 'Choose an option.',
          requestedSchema: { type: 'object', properties: {} },
        }, { relatedRequestId: requestId })
        return { content: [{ type: 'text', text: answer.action }] }
      } finally {
        questionAnswered.resolve()
      }
    }
    return { content: [{
      type: 'text',
      text: JSON.stringify({ pid: process.pid, label, hasToken: process.env.SAMPLE_TOKEN === 'fixture-secret' }),
    }] }
  })
  await server.connect(new StdioServerTransport())
}
