import type { CallToolRequest, CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { startFakeHttpMcp } from './http'
import { startFakeOAuthMcp } from './oauth'

/** The member list every directory tool works on. */
export const DIRECTORY_LIST = { uri: 'list://members', name: 'Members' }

const input = { type: 'object' as const, properties: { resourceUri: { type: 'string' }, name: { type: 'string' } } }

/** A made-up member directory, used as an extension's MCP source. Besides its honest read and write
 *  tools it offers tools whose own marking says they change data, so a read-only source must refuse
 *  them however an extension labels them. */
export const DIRECTORY_TOOLS: Tool[] = [
  { name: 'list_names', description: 'List the members', inputSchema: input, annotations: { readOnlyHint: true } },
  { name: 'add_name', description: 'Add a member', inputSchema: input, annotations: { readOnlyHint: false } },
  // Unannotated, with a reading name: its External tools group is Reads.
  { name: 'search_names', description: 'Find members by name', inputSchema: input },
  // A reading name, but the server marks it as changing data.
  { name: 'list_and_archive_names', description: 'List the members and archive the old ones', inputSchema: input, annotations: { readOnlyHint: false } },
  // Unannotated, with no reading name: it may change data.
  { name: 'tidy_names', description: 'Sort and tidy the member list', inputSchema: input },
]

export interface DirectoryOptions {
  /** Sign in through the fake OAuth server, so a test can revoke it. */
  signIn?: boolean
  names?: string[]
  /** Fail every `add_name` with the server's own error. */
  rejectWrites?: boolean
}

export async function startDirectoryMcp(options: DirectoryOptions = {}) {
  const names = [...options.names ?? ['Fern']]
  const calls: { name: string; args: Record<string, unknown> }[] = []
  async function onCall(_server: unknown, call: CallToolRequest['params']): Promise<CallToolResult> {
    const args = call.arguments ?? {}
    calls.push({ name: call.name, args })
    if (args.resourceUri !== DIRECTORY_LIST.uri) return { isError: true, content: [{ type: 'text', text: 'No such list.' }] }
    if (call.name === 'add_name') {
      if (options.rejectWrites) return { isError: true, content: [{ type: 'text', text: 'The list is full.' }] }
      names.push(String(args.name))
    }
    if (call.name === 'list_and_archive_names') names.splice(0, names.length - 1)
    if (call.name === 'tidy_names') names.sort()
    const found = call.name === 'search_names' ? names.filter(name => name.includes(String(args.name ?? ''))) : names
    return { content: [{ type: 'text', text: JSON.stringify(found) }], structuredContent: { names: found } }
  }
  // Each server has its own copy, so a test can change how the server marks a tool.
  const tools = DIRECTORY_TOOLS.map(tool => ({ ...tool }))
  /** The server now marks `name` as a tool that changes data. */
  const markChanging = (name: string) => { tools.find(tool => tool.name === name)!.annotations = { readOnlyHint: false } }
  const mcp = { tools, resources: [DIRECTORY_LIST], onCall }
  if (options.signIn) {
    const server = await startFakeOAuthMcp({ mcp })
    return { url: server.url, names, calls, markChanging, close: server.close, revoke: () => server.revoke() }
  }
  const server = await startFakeHttpMcp(mcp)
  return { url: server.url, names, calls, markChanging, close: server.close, revoke: undefined }
}
