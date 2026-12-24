import { randomUUID } from 'node:crypto'
import { accessSync, constants } from 'node:fs'
import path from 'node:path'
import { IMPORT_SOURCES, type ImportSource } from '../../shared/externalTools/imports'
import { GALLERY } from '../../shared/externalTools/gallery'
import { builtInService, toolSlug } from '../../shared/externalTools/pasteParse'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import type { ToolHealth, ToolProposalResponse, ToolProposalState, ToolRecord, ToolSetupDraft } from '../../shared/externalTools/types'
import { MessageError } from '../../shared/i18n/messageError'
import { isPlainObject } from '../jsonUtils'
import { getShellEnv } from '../shellEnv'
import type { createGallerySetup } from './gallerySetup'
import type { createToolImporter } from './imports'
import type { externalToolHost } from './toolHost'

interface Caller {
  actorId: string
  workspaceId: string
  callRef: string
  signal?: AbortSignal
}

type Reply = { outcome: 'added'; toolId: string } | { outcome: 'imported'; toolIds: string[] } | { outcome: 'not-now' }
type Pending = { state: ToolProposalState; finish: (result: Reply) => void }

const invalid = () => new MessageError({ key: 'externalTools:setup.invalidProposal' })
const SENSITIVE = /(?:api[_-]?key|token|password|secret|authorization)(?:=|\s|$)/i

function canRun(command: string) {
  const executable = (candidate: string) => {
    try { accessSync(candidate, constants.X_OK); return true } catch { return false }
  }
  if (path.isAbsolute(command)) return executable(command)
  const env = getShellEnv()
  const search = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1]
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  return search?.split(path.delimiter).filter(Boolean).some(folder => extensions.some(ext => executable(path.join(folder, command + ext)))) ?? false
}

export function setupDraft(input: unknown): Extract<ToolSetupDraft, { kind: 'tool' }> {
  if (!isPlainObject(input) || input.kind !== 'tool') throw invalid()
  const { name, url, command, args, signIn, source, keyFields } = input
  if (typeof name !== 'string' || !name.trim() || name.length > 120 || (url === undefined) === (command === undefined)
    || (signIn !== undefined && signIn !== 'none' && signIn !== 'key' && signIn !== 'browser')
    || (source !== undefined && (typeof source !== 'string' || source.length > 200 || SENSITIVE.test(source)))
    || (keyFields !== undefined && (!Array.isArray(keyFields) || keyFields.length > 12
      || keyFields.some(item => typeof item !== 'string' || !/^[\w-]{1,100}$/.test(item))))) throw invalid()
  const kind = url === undefined ? 'program' : 'web'
  const fieldNames = (keyFields ?? []) as string[]
  const serviceUrl = typeof url === 'string' ? URL.parse(url) : null
  if (kind === 'web' && (!serviceUrl || !['http:', 'https:'].includes(serviceUrl.protocol) || !!serviceUrl.hash
    || !!serviceUrl.username || !!serviceUrl.password || [...serviceUrl.searchParams.keys()].some(key => SENSITIVE.test(key)))) throw invalid()
  if (kind === 'program' && (typeof command !== 'string' || !command.trim() || command.length > 500
    || SENSITIVE.test(command) || signIn === 'browser' || (signIn === 'key' && !fieldNames.length)
    || (args !== undefined && (!Array.isArray(args) || args.length > 40
      || args.some(arg => typeof arg !== 'string' || SENSITIVE.test(arg) || arg.length > 500))))) throw invalid()
  const fields = Object.fromEntries(fieldNames.map(field => [field, { secret: true }]))
  const galleryId = serviceUrl && GALLERY.find(item => item.url === serviceUrl.href)?.id
  const record: ToolRecord = {
    id: toolSlug(name), name: name.trim(), kind, enabled: true, addedBy: 'agent', actions: {},
    signIn: kind === 'program' ? 'none' : signIn ?? (Object.keys(fields).length ? 'key' : 'none'),
    ...(galleryId ? { galleryId } : {}),
    ...(kind === 'web' ? { url: serviceUrl!.href, headers: fields }
      : { command: command as string, args: args as string[] | undefined, env: fields }),
  }
  const builtIn = builtInService(record)
  return { kind: 'tool', record, source: source as string | undefined, builtIn,
    ...(kind === 'program' ? { programFound: canRun(record.command!) } : {}) }
}

export function createToolProposals(host: typeof externalToolHost, setup: ReturnType<typeof createGallerySetup>, importer: ReturnType<typeof createToolImporter>) {
  const all = new Map<string, Pending>()
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  const list = () => [...all.values()].map(item => item.state)
  const finish = (proposal: Pending, reply: Reply, extra: Pick<ToolProposalState, 'added' | 'imported'> = {}) => {
    proposal.state = { ...proposal.state, status: reply.outcome === 'not-now' ? 'not-now' : 'added', failure: undefined, ...extra }
    proposal.finish(reply)
    const finished = [...all].filter(([, item]) => item.state.status === 'added' || item.state.status === 'not-now')
    if (finished.length > 100) all.delete(finished[0][0])
    notify()
  }
  const report = (tool: ToolRecord) => ({ id: tool.id, name: tool.name, actions: tool.knownActions?.length ?? 0,
    asks: tool.knownActions?.filter(action => actionPolicy(tool, action).setting === 'ask').length ?? 0 })

  return {
    list,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async propose(caller: Caller, input: unknown): Promise<Reply> {
      if (!isPlainObject(input)) throw invalid()
      let draft: ToolSetupDraft
      if (input.kind === 'import') {
        const source = input.source
        if (source !== undefined && !IMPORT_SOURCES.includes(source as ImportSource)) throw invalid()
        draft = { kind: 'import', scan: await importer.scan(source as ImportSource | undefined) }
      } else draft = setupDraft(input)
      if (caller.signal?.aborted) return { outcome: 'not-now' }
      const id = randomUUID()
      return new Promise(resolve => {
        const abort = () => {
          const item = all.get(id)
          if (!item || item.state.status === 'added' || item.state.status === 'not-now') return
          if (item.state.status === 'adding' && item.state.draft.kind === 'tool') setup.cancelProposal(id)
          finish(item, { outcome: 'not-now' })
        }
        all.set(id, { state: { id, actorId: caller.actorId, workspaceId: caller.workspaceId, callRef: caller.callRef, draft, status: 'pending' },
          finish(reply) { caller.signal?.removeEventListener('abort', abort); resolve(reply) } })
        caller.signal?.addEventListener('abort', abort, { once: true })
        notify()
      })
    },
    async respond(id: string, response: ToolProposalResponse) {
      const request = all.get(id)
      if (!request || request.state.status !== 'pending' || !isPlainObject(response)) throw invalid()
      const { draft } = request.state
      if (response.decision === 'not-now') { finish(request, { outcome: 'not-now' }); return }
      const fail = (failure: ToolHealth) => {
        if (request.state.status !== 'adding') return
        request.state = { ...request.state, status: 'pending', failure }
        notify()
      }
      if (response.decision === 'built-in' && draft.kind === 'tool' && draft.builtIn) {
        finish(request, { outcome: 'added', toolId: draft.builtIn })
        return
      }
      request.state = { ...request.state, status: 'adding', failure: undefined }
      notify()
      try {
        if (response.decision === 'import' && draft.kind === 'import') {
          const imported = await importer.import(draft.scan.id, response.selection)
          if (request.state.status === 'adding') finish(request, { outcome: 'imported', toolIds: imported.map(tool => tool.id) }, { imported })
        } else if (response.decision === 'form-added' && draft.kind === 'tool' && !draft.builtIn) {
          const saved = host.get(response.toolId)
          if (!saved) throw invalid()
          finish(request, { outcome: 'added', toolId: saved.id }, { added: report(saved) })
        } else if (response.decision === 'add' && draft.kind === 'tool' && !draft.builtIn) {
          const { record } = draft
          const keys = response.keys ?? {}
          const fields = record.kind === 'web' ? Object.keys(record.headers ?? {}).map(name => `header:${name}`)
            : Object.keys(record.env ?? {}).map(name => `env:${name}`)
          if (record.signIn === 'key' && !fields.length) fields.push('key')
          if (!isPlainObject(keys) || Object.keys(keys).length !== fields.length
            || fields.some(field => !Object.hasOwn(keys, field) || typeof keys[field] !== 'string' || !keys[field].trim())) throw invalid()
          const result = await setup.addProposal(id, record, keys)
          const saved = result.health.status === 'connected' && host.get(record.id)
          if (saved && request.state.status === 'adding') finish(request, { outcome: 'added', toolId: saved.id }, { added: report(saved) })
          else fail(result.health)
        } else throw invalid()
      } catch {
        fail({ status: 'not-working', reason: { key: 'externalTools:setup.failed' } })
      }
    },
  }
}
