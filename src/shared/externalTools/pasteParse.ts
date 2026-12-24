import { englishT } from '../i18n'
import { parseTree, type ParseError } from 'jsonc-parser'
import type { MessageRef } from '../i18n'
import type { ToolField, ToolRecord } from './types'

const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|AUTH|BEARER/i

export interface PastedTool {
  record: ToolRecord
  credentials: Record<string, string>
  builtIn?: 'brave' | 'firecrawl'
}

export type PasteResult = { tools: PastedTool[] } | { error: MessageRef }

function object(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : undefined
}

export function toolSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool'
}

export function builtInService(record: ToolRecord): PastedTool['builtIn'] {
  const host = record.url ? URL.parse(record.url)?.hostname : undefined
  const command = [record.command, ...record.args ?? []].filter(Boolean).join(' ')
  if (host === 'mcp.search.brave.com' ||
    /(?:^|[ /])(?:(?:@brave\/)?brave-search-mcp-server|@modelcontextprotocol\/server-brave-search)(?:[@ .]|$)/i.test(command)) return 'brave'
  if (host === 'mcp.firecrawl.dev' || /(?:^|[ /])firecrawl-mcp(?:[@ .]|$)/i.test(command)) return 'firecrawl'
}

function config(name: string, input: unknown): PastedTool {
  const source = object(input)
  if (!source || !name.trim()) throw new Error(englishT('externalTools:pastedConfiguration.invalidTool'))
  const credentials: Record<string, string> = {}
  function fields(values: unknown, prefix: string): Record<string, ToolField> | undefined {
    if (values === undefined) return
    const sourceFields = object(values)
    if (!sourceFields) throw new Error(englishT('externalTools:pastedConfiguration.invalidToolFields'))
    return Object.fromEntries(Object.entries(sourceFields).map(([label, value]) => {
      if (typeof value !== 'string') throw new Error(englishT('externalTools:pastedConfiguration.invalidFieldValue'))
      if (SECRET_NAME.test(label) || /^Bearer\s/i.test(value)) {
        credentials[prefix + label] = value
        return [label, { secret: true }]
      }
      return [label, { secret: false, value }]
    }))
  }
  const common = { id: toolSlug(name), name, enabled: true, actions: {}, addedBy: 'paste', signIn: 'none' } as const
  let record: ToolRecord
  if (typeof source.url === 'string') {
    const address = URL.parse(source.url)
    if (!address || (address.protocol !== 'http:' && address.protocol !== 'https:') || address.username || address.password) throw new Error(englishT('externalTools:pastedConfiguration.invalidAddress'))
    record = { ...common, kind: 'web', url: source.url, headers: fields(source.headers, 'header:') }
  } else if (typeof source.command === 'string' && source.command.trim()) {
    const args = source.args ?? []
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error(englishT('externalTools:pastedConfiguration.invalidArgs'))
    record = { ...common, kind: 'program', command: source.command, args, env: fields(source.env, 'env:') }
  } else throw new Error(englishT('externalTools:pastedConfiguration.invalidTool'))

  return { record, credentials, builtIn: builtInService(record) }
}

export function parsePaste(text: string): PasteResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    const errors: ParseError[] = []
    parseTree(text, errors, { disallowComments: true })
    const lines = text.slice(0, errors[0]?.offset ?? 0).split('\n')
    return { error: {
      key: 'externalTools:paste.parseError',
      params: { line: lines.length, column: lines.at(-1)!.length + 1 },
    } }
  }
  try {
    const data = object(parsed)
    if (!data) throw new Error(englishT('externalTools:pastedConfiguration.invalidSetup'))
    const servers = object(data.mcpServers)
    const name = typeof data.name === 'string' ? data.name : typeof data.url === 'string'
      ? URL.parse(data.url)?.hostname : typeof data.command === 'string' ? data.command.split(/[/\\]/).at(-1) : undefined
    const tools = servers ? Object.entries(servers).map(([name, value]) => config(name, value))
      : name ? [config(name, data)] : []
    if (!tools.length) throw new Error(englishT('externalTools:pastedConfiguration.noTools'))
    return { tools }
  } catch {
    return { error: { key: 'externalTools:errors.invalidTool' } }
  }
}
