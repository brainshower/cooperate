import { englishT } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { IMPORT_SOURCES, type ImportChoice, type ImportScan, type ImportSource, type ImportedTool } from '../../shared/externalTools/imports'
import { GALLERY } from '../../shared/externalTools/gallery'
import { builtInService, toolSlug } from '../../shared/externalTools/pasteParse'
import type { ToolDraftSave, ToolField, ToolRecord } from '../../shared/externalTools/types'
import { MessageError } from '../../shared/i18n/messageError'
import { isPlainObject } from '../jsonUtils'
import { KeyedLock } from '../keyedLock'
import { readToolRecord } from './toolStore'
import type { externalToolHost } from './toolHost'

const SECRET = /key|token|secret|password|auth|bearer|signature/i
const MISSING = /^\s*(?:\$\{[^}]+\}|\$[A-Z_][A-Z0-9_]*|\{\{[^}]+\}\})\s*$/i

export function importPaths(home = homedir(), platform: NodeJS.Platform = process.platform, appData = process.env.APPDATA) {
  const file = platform === 'win32' ? path.win32 : path.posix
  const desktop = platform === 'win32' ? file.join(appData || file.join(home, 'AppData', 'Roaming'), 'Claude')
    : platform === 'darwin' ? file.join(home, 'Library', 'Application Support', 'Claude') : file.join(home, '.config', 'Claude')
  return {
    'claude-desktop': file.join(desktop, 'claude_desktop_config.json'),
    'claude-code': file.join(home, '.claude.json'),
    cursor: file.join(home, '.cursor', 'mcp.json'),
    codex: file.join(home, '.codex', 'config.toml'),
  } satisfies Record<ImportSource, string>
}

function fields(value: unknown, references: unknown, prefix: 'header' | 'env', credentials: Record<string, string>): Record<string, ToolField> {
  const result: [string, ToolField][] = []
  if (isPlainObject(value)) for (const [name, field] of Object.entries(value)) {
    if (!name.trim() || typeof field !== 'string') continue
    if (field && !MISSING.test(field)) credentials[`${prefix}:${name}`] = field
    result.push([name, { secret: true }])
  }
  if (isPlainObject(references)) for (const name of Object.keys(references)) {
    if (name.trim() && !result.some(([existing]) => existing === name)) result.push([name, { secret: true }])
  }
  if (prefix === 'env' && Array.isArray(references)) for (const name of references) {
    if (typeof name === 'string' && name.trim() && !result.some(([existing]) => existing === name)) result.push([name, { secret: true }])
  }
  return Object.fromEntries(result)
}

function importedDraft(name: string, input: unknown): ToolDraftSave | undefined {
  if (!isPlainObject(input) || input.enabled === false || !name.trim()) return
  const credentials: Record<string, string> = {}
  const common = { id: toolSlug(name), name, enabled: true, actions: {}, addedBy: 'import', signIn: 'none' } as const
  let record: ToolRecord
  if (typeof input.url === 'string') {
    const url = URL.parse(input.url)
    if (!url || !['http:', 'https:'].includes(url.protocol)) return
    url.hash = ''
    const headers = fields(input.headers ?? input.http_headers, input.env_http_headers, 'header', credentials)
    if (url.username || url.password) {
      headers.Authorization = { secret: true }
      credentials['header:Authorization'] = 'Basic ' + Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')
      url.username = ''; url.password = ''
    }
    if (typeof input.bearer_token_env_var === 'string' && !Object.keys(headers).some(name => name.toLowerCase() === 'authorization')) {
      headers.Authorization = { secret: true }
    }
    const credentialQuery = [...new Set([...url.searchParams.keys()].filter(key => SECRET.test(key)))]
    for (const key of credentialQuery) {
      const value = url.searchParams.get(key)!
      if (value && !MISSING.test(value)) credentials[`query:${key}`] = value
      url.searchParams.delete(key)
    }
    const entry = GALLERY.find(item => item.url && URL.parse(item.url)?.origin === url.origin)
    const hasFields = Object.keys(headers).length || credentialQuery.length
    const browser = input.signIn === 'browser' || input.oauth === true || isPlainObject(input.oauth) ||
      (!hasFields && entry?.signIn === 'browser')
    record = { ...common, kind: 'web', url: url.href, headers, ...(credentialQuery.length ? { credentialQuery } : {}),
      ...(entry ? { galleryId: entry.id } : {}), signIn: browser ? 'browser' : hasFields ? 'key' : 'none' }
  } else if (typeof input.command === 'string' && input.command.trim()) {
    if (input.args !== undefined && (!Array.isArray(input.args) || input.args.some(arg => typeof arg !== 'string'))) return
    const args: string[] = [...(input.args as string[] | undefined ?? [])]
    const credentialArgs: number[] = []
    for (let index = 0; index < args.length; index++) {
      const part = args[index]
      const match = /^(--[^=]+)(?:=(.*))?$/.exec(part)
      if (match && SECRET.test(match[1])) {
        if (match[2] !== undefined) {
          if (match[2] && !MISSING.test(match[2])) credentials[`arg:${index}`] = match[2]
          args[index] = match[1] + '='
          credentialArgs.push(index)
        } else if (index + 1 < args.length && !args[index + 1].startsWith('--')) {
          index++
          if (args[index] && !MISSING.test(args[index])) credentials[`arg:${index}`] = args[index]
          args[index] = ''
          credentialArgs.push(index)
        }
      } else if (/^(?:-H|--header)$/.test(part) && index + 1 < args.length) {
        const split = /^([^:]+:\s*)(.*)$/.exec(args[index + 1])
        if (split && SECRET.test(split[1])) {
          index++
          if (split[2] && !MISSING.test(split[2])) credentials[`arg:${index}`] = split[2]
          args[index] = split[1]
          credentialArgs.push(index)
        }
      }
    }
    record = { ...common, kind: 'program', command: input.command, args,
      env: fields(input.env, input.env_vars, 'env', credentials), ...(credentialArgs.length ? { credentialArgs } : {}) }
  } else return
  return { record: readToolRecord(record), credentials }
}

export function parseImportFile(text: string, source: ImportSource): ToolDraftSave[] {
  const data: unknown = source === 'codex' ? parseToml(text) : JSON.parse(text)
  if (!isPlainObject(data)) throw new Error(englishT('externalTools:configurationImport.invalidConfiguration'))
  const definitions = data[source === 'codex' ? 'mcp_servers' : 'mcpServers']
  if (definitions === undefined) return []
  if (!isPlainObject(definitions)) throw new Error(englishT('externalTools:configurationImport.invalidServers'))
  return Object.entries(definitions).flatMap(([name, raw]) => {
    const draft = importedDraft(name, raw)
    return draft ? [draft] : []
  })
}

function identity(record: ToolRecord) {
  return record.kind === 'web' ? URL.parse(record.url ?? '')?.href : JSON.stringify([record.command, record.args ?? []])
}

async function readImportFile(file: string): Promise<string | undefined> {
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error(englishT('externalTools:configurationImport.configurationUnreadable'))
      return await handle.readFile('utf8')
    } finally { await handle.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

export function createToolImporter(host: typeof externalToolHost, paths?: Record<ImportSource, string>) {
  const snapshots = new Map<string, Map<string, ToolDraftSave>>()
  const lock = new KeyedLock()
  const pathsForScan = () => {
    if (paths) return paths
    if (process.env.CATE_E2E !== '1') return importPaths()
    const fixture = process.env.CATE_E2E_EXTERNAL_TOOLS_HOME
    return fixture ? importPaths(fixture, process.platform, fixture) : undefined
  }
  return {
    async scan(source?: ImportSource): Promise<ImportScan> {
      const id = randomUUID()
      const selected = new Map<string, ToolDraftSave>()
      const files = pathsForScan()
      const installed = host.list()
      const sources = source ? IMPORT_SOURCES.filter(candidate => candidate === source) : IMPORT_SOURCES
      const groups = await Promise.all(sources.map(async kind => {
        if (!files) return { source: kind, tools: [] }
        const file = files[kind]
        try {
          const input = await readImportFile(file)
          const drafts = input === undefined ? [] : parseImportFile(input, kind)
          const tools = drafts.map(({ record, credentials }, index): ImportChoice => {
            const entry = `${kind}:${index}`
            const duplicate = !!builtInService(record) || installed.some(tool => identity(tool) === identity(record))
            const fields = [...Object.keys(record.headers ?? {}).map(name => `header:${name}`), ...Object.keys(record.env ?? {}).map(name => `env:${name}`),
              ...(record.credentialArgs ?? []).map(index => `arg:${index}`), ...(record.credentialQuery ?? []).map(key => `query:${key}`)]
            const missing = fields.some(key => !Object.hasOwn(credentials, key))
            if (!duplicate) selected.set(entry, { record, credentials })
            return { id: entry, name: record.name, kind: record.kind,
              connection: record.kind === 'web' ? new URL(record.url!).host : [record.command, ...record.args ?? []].join(' '),
              status: duplicate ? 'duplicate' : missing ? 'needs-key' : record.signIn === 'browser' ? 'needs-sign-in'
                : Object.keys(credentials).length ? 'key-found' : 'no-sign-in' }
          })
          return { source: kind, tools }
        } catch {
          return { source: kind, tools: [], errorFile: path.basename(file) }
        }
      }))
      snapshots.set(id, selected)
      if (snapshots.size > 16) snapshots.delete(snapshots.keys().next().value!)
      return { id, groups }
    },
    import(scanId: string, selection: string[]): Promise<ImportedTool[]> {
      return lock.run('import', async () => {
        const snapshot = snapshots.get(scanId)
        if (!snapshot || !Array.isArray(selection) || !selection.length || selection.some(id => !snapshot.has(id))) {
          throw new MessageError({ key: 'externalTools:import.invalidSelection' })
        }
        const records = host.list()
        const existing = new Set(records.map(identity))
        const ids = new Set(records.map(tool => tool.id))
        const added: ToolDraftSave[] = []
        for (const key of new Set(selection)) {
          const { record, credentials } = snapshot.get(key)!
          const name = identity(record)
          if (existing.has(name)) continue
          existing.add(name)
          let id = record.id, suffix = 2
          while (ids.has(id)) id = `${record.id}-${suffix++}`
          ids.add(id)
          added.push({ record: { ...record, id }, credentials })
        }
        if (!added.length) return []
        const accepted = await host.addDrafts(added)
        snapshots.delete(scanId)
        return await Promise.all(accepted.map(async ({ id, name }) => ({
          id, name, health: await host.inspectHealth(id).catch(() => undefined) ?? { status: 'not-working' },
        })))
      })
    },
  }
}
