import path from 'node:path'
import type { ActionInfo, ExternalToolsFile, ToolField, ToolRecord } from '../../shared/externalTools/types'
import type { MessageRef } from '../../shared/i18n'
import { MessageError } from '../../shared/i18n/messageError'
import { createJsonStateFile } from '../jsonStateFile'
import { isPlainObject } from '../jsonUtils'

type DiskTool = ToolRecord & Record<string, unknown>
type DiskFile = Omit<ExternalToolsFile, 'tools'> & { tools: DiskTool[] } & Record<string, unknown>

const sources = new Set(['gallery', 'google-workspace', 'paste', 'form', 'import', 'agent'])

function invalidTool(): never {
  throw new MessageError({ key: 'externalTools:errors.invalidTool' })
}

function validFields(input: unknown): Record<string, ToolField> | undefined {
  if (input === undefined) return undefined
  if (!isPlainObject(input)) invalidTool()
  return Object.fromEntries(Object.entries(input).map(([name, field]) => {
    if (!name.trim() || !isPlainObject(field) || typeof field.secret !== 'boolean') invalidTool()
    if (field.secret) return [name, { secret: true }]
    if (typeof field.value !== 'string') invalidTool()
    return [name, { secret: false, value: field.value }]
  }))
}

function validSettings(input: unknown): ToolRecord['actions'] {
  if (!isPlainObject(input)) invalidTool()
  return Object.fromEntries(Object.entries(input).map(([name, action]) => {
    if (!isPlainObject(action)) invalidTool()
    const { setting, group, movedByUser, isNew } = action
    return [name, {
      ...(setting === 'on' || setting === 'ask' || setting === 'off' ? { setting } : {}),
      ...(group === 'reads' || group === 'changes' || group === 'sends' ? { group } : {}),
      ...(typeof movedByUser === 'boolean' ? { movedByUser } : {}),
      ...(typeof isNew === 'boolean' ? { isNew } : {}),
    }]
  }))
}

function validActions(input: unknown): ActionInfo[] | undefined {
  if (input === undefined) return undefined
  if (!Array.isArray(input)) invalidTool()
  return input.map((action: unknown) => {
    if (!isPlainObject(action) || typeof action.name !== 'string' || !isPlainObject(action.inputSchema) ||
      action.inputSchema.type !== 'object') invalidTool()
    const { name, title, description, inputSchema, hints } = action
    return {
      name,
      inputSchema: { ...inputSchema, type: 'object' },
      ...(typeof title === 'string' ? { title } : {}),
      ...(typeof description === 'string' ? { description } : {}),
      ...(isPlainObject(hints) ? { hints: {
        readOnlyHint: typeof hints.readOnlyHint === 'boolean' ? hints.readOnlyHint : undefined,
        destructiveHint: typeof hints.destructiveHint === 'boolean' ? hints.destructiveHint : undefined,
        openWorldHint: typeof hints.openWorldHint === 'boolean' ? hints.openWorldHint : undefined,
        idempotentHint: typeof hints.idempotentHint === 'boolean' ? hints.idempotentHint : undefined,
      } } : {}),
    }
  })
}

export function readToolRecord(input: unknown): ToolRecord {
  if (!isPlainObject(input)) invalidTool()
  const { id, name, kind, url, command, args, signIn, enabled, addedBy, galleryId, oauthClient } = input
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(id) ||
    typeof name !== 'string' || !name.trim() || typeof enabled !== 'boolean' ||
    (signIn !== 'browser' && signIn !== 'key' && signIn !== 'none')) invalidTool()
  if (kind !== 'web' && kind !== 'program') invalidTool()

  const record: ToolRecord = { id, name, enabled, kind, signIn, actions: validSettings(input.actions) }
  if (kind === 'web') {
    const address = typeof url === 'string' ? URL.parse(url) : null
    if (!address || !['http:', 'https:'].includes(address.protocol) || address.username || address.password) invalidTool()
    record.url = url as string
    if (input.credentialQuery !== undefined) {
      if (!Array.isArray(input.credentialQuery) || input.credentialQuery.some(key => typeof key !== 'string' || !key)) invalidTool()
      record.credentialQuery = [...new Set(input.credentialQuery)]
    }
    const headers = validFields(input.headers)
    if (headers !== undefined) record.headers = headers
  } else {
    if (typeof command !== 'string' || !command.trim()) invalidTool()
    record.command = command
    if (args !== undefined) {
      if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) invalidTool()
      record.args = args
      if (input.credentialArgs !== undefined) {
        if (!Array.isArray(input.credentialArgs) || input.credentialArgs.some(index => !Number.isInteger(index) || index < 0 || index >= args.length)) invalidTool()
        record.credentialArgs = [...new Set(input.credentialArgs)]
      }
    }
    const env = validFields(input.env)
    if (env !== undefined) record.env = env
  }
  if (oauthClient !== undefined) {
    if (!isPlainObject(oauthClient) || typeof oauthClient.clientId !== 'string' ||
      typeof oauthClient.hasSecret !== 'boolean') invalidTool()
    record.oauthClient = { clientId: oauthClient.clientId, hasSecret: oauthClient.hasSecret }
  }
  if (typeof addedBy === 'string' && sources.has(addedBy)) record.addedBy = addedBy as ToolRecord['addedBy']
  if (typeof galleryId === 'string') record.galleryId = galleryId
  const knownActions = validActions(input.knownActions)
  if (knownActions !== undefined) record.knownActions = knownActions
  return record
}

const standardFields = new Set([
  'id', 'name', 'kind', 'enabled', 'signIn', 'actions', 'url', 'headers', 'command', 'args', 'env',
  'oauthClient', 'addedBy', 'galleryId', 'knownActions', 'credentialArgs', 'credentialQuery',
])

function diskTool(record: ToolRecord, previous?: Record<string, unknown>): DiskTool {
  const unknownFields = Object.entries(previous ?? {}).filter(([key]) => !standardFields.has(key))
  return { ...Object.fromEntries(unknownFields), ...record }
}

export function createToolStore(dir?: string) {
  const state = createJsonStateFile<DiskFile>({
    dir,
    filename: 'external-tools.json',
    defaults: { version: 1, tools: [] },
    normalize(input) {
      if (!isPlainObject(input) || input.version !== 1 || !Array.isArray(input.tools)) invalidTool()
      const tools = input.tools.map((tool: unknown) => diskTool(readToolRecord(tool), tool as Record<string, unknown>))
      if (new Set(tools.map(tool => tool.id)).size !== tools.length) invalidTool()
      return { ...input, version: 1, tools }
    },
  })

  function store(next: DiskFile) {
    try {
      state.setSync(next)
    } catch (error) {
      throw new MessageError({ key: 'externalTools:errors.saveFailed' }, undefined, error)
    }
  }

  return {
    lastFailure(id: string): MessageRef | undefined {
      const key = state.get().tools.find(tool => tool.id === id)?.lastConnectionFailure
      if (typeof key !== 'string' || !/^externalTools:health\.[a-zA-Z]+$/.test(key)) return undefined
      const tool = readToolRecord(state.get().tools.find(tool => tool.id === id))
      return { key: key as MessageRef['key'], ...(key === 'externalTools:health.missingProgram'
        ? { params: { command: path.basename(tool.command ?? '').replace(/\.(?:cmd|exe)$/i, '') } } : {}) }
    },
    setLastFailure(id: string, key?: MessageRef['key']) {
      const current = state.get()
      if (!current.tools.some(tool => tool.id === id && tool.lastConnectionFailure !== key)) return
      store({ ...current, tools: current.tools.map(tool => tool.id === id
        ? { ...tool, lastConnectionFailure: key } : tool) })
    },
    list: () => state.get().tools.map(readToolRecord),
    get(id: string) {
      const record = state.get().tools.find(tool => tool.id === id)
      return record && readToolRecord(record)
    },
    save(input: ToolRecord) {
      const record = readToolRecord(input)
      const current = state.get()
      const previous = current.tools.find(tool => tool.id === record.id)
      const tools = previous
        ? current.tools.map(tool => tool.id === record.id ? diskTool(record, previous) : tool)
        : [...current.tools, diskTool(record)]
      store({ ...current, tools })
      return record
    },
    addMany(inputs: ToolRecord[]) {
      const records = inputs.map(readToolRecord)
      const current = state.get()
      const ids = new Set(current.tools.map(tool => tool.id))
      const names = new Set(current.tools.map(tool => tool.name.toLocaleLowerCase()))
      for (const tool of records) {
        const name = tool.name.toLocaleLowerCase()
        if (ids.has(tool.id) || names.has(name)) throw new MessageError({ key: 'externalTools:form.duplicateName' })
        ids.add(tool.id)
        names.add(name)
      }
      store({ ...current, tools: [...current.tools, ...records.map(tool => diskTool(tool))] })
      return records
    },
    remove(id: string) {
      const current = state.get()
      const tools = current.tools.filter(tool => tool.id !== id)
      if (tools.length !== current.tools.length) store({ ...current, tools })
    },
    watch(notify: () => void) {
      state.startWatching(notify)
      return () => state.stopWatching()
    },
  }
}

export type ToolStore = ReturnType<typeof createToolStore>
