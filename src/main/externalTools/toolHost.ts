import { homedir } from 'node:os'
import type { ChildProcess } from 'node:child_process'
import { McpError } from '@modelcontextprotocol/sdk/types.js'
import { optimizationCaptureActive, recordJournalEvent } from '../journal/captureRuntime'
import { mcpFailureEvent, mcpServerExitEvent, rememberMcpCallFailure, takeMcpCallFailure, safeServerErrorText, serverErrorText } from '../journal/mcpJournal'
import { redact } from './redact'
import { connectElicitation } from './elicitation'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { BRAND } from '../../shared/brand'
import { isFigmaWrite } from '../../shared/externalTools/actionGroups'
import { OAUTH_CLIENT_SECRET, OAUTH_SESSION, oauthAccount, oauthSecrets, readOAuthSession, refreshOAuth, type OAuthSession } from './oauth'
import type { ActionGroup, ActionInfo, ActionSetting, ToolFailureDiagnostic, ToolField, ToolDraftSave, ToolHealth, ToolRecord, ToolTestResult } from '../../shared/externalTools/types'
import { MessageError } from '../../shared/i18n/messageError'
import { englishT } from '../../shared/i18n'
import log from '../logger'
import { KeyedLock } from '../keyedLock'
import { getShellEnv } from '../shellEnv'
import { connectionFailure } from './health'
import { diagnosticReason, recordToolFailure } from './diagnostics'
import { createToolSecrets, type ToolSecrets } from './toolSecrets'
import { createToolStore, readToolRecord, type ToolStore } from './toolStore'

const IDLE_MS = 10 * 60 * 1000
const CONNECT_TIMEOUT_MS = 30_000
export const externalToolCapabilities = { elicitation: { form: {} } }

interface Connection {
  tool: ToolRecord
  client: Client
  ready: Promise<ToolTestResult>
  abort: AbortController
  closing?: Promise<void>
  credentials?: string[]
  oauthExpiresAt?: number
  idle?: ReturnType<typeof setTimeout>
  work: number
  closed: boolean
  stderr?: Buffer
  exit?: { exitCode: number | null; signal: string | null; stderrTail?: string }
  connectedAt?: number
  transport?: JournalStdioTransport
  sentCalls?: number
  elicit?: ReturnType<typeof connectElicitation>
}

export class ConnectionProblem extends Error {
  constructor(readonly health: ToolHealth, readonly diagnostic?: ToolFailureDiagnostic, readonly serverText?: string, cause?: unknown) {
    super(health.status, { cause })
  }
}

function fieldValues(fields: Record<string, ToolField> | undefined, secrets: Record<string, string>, prefix: string) {
  return Object.fromEntries(Object.entries(fields ?? {}).map(([field, entry]) => {
    const value = entry.secret ? secrets[prefix + field] : entry.value
    if (value === undefined) throw new ConnectionProblem({ status: 'needs-key' })
    return [field, value]
  }))
}

function storedValue(secrets: Record<string, string>, field: string) {
  if (!Object.hasOwn(secrets, field)) throw new ConnectionProblem({ status: 'needs-key' })
  return secrets[field]
}

class JournalStdioTransport extends StdioClientTransport {
  exitCode: number | null = null
  signal: string | null = null

  override start(): Promise<void> {
    const started = super.start()
    // The SDK's public close callback omits exit status. Its pinned transport
    // allocates the child synchronously. Capture before its own close handler.
    const child = Reflect.get(this, '_process') as ChildProcess | undefined
    child?.prependOnceListener('close', (code, signal) => {
      this.exitCode = code
      this.signal = signal
    })
    return started
  }
}

function openTransport(tool: ToolRecord, secrets: Record<string, string>, oauth?: OAuthSession): Transport {
  if (tool.kind === 'program') {
    return new JournalStdioTransport({
      command: tool.command!,
      args: tool.args?.map((arg, index) => tool.credentialArgs?.includes(index) ? arg + storedValue(secrets, `arg:${index}`) : arg),
      env: { ...getShellEnv(), ...fieldValues(tool.env, secrets, 'env:') },
      stderr: 'pipe',
    })
  }

  const headers = new Headers(fieldValues(tool.headers, secrets, 'header:'))
  if (tool.signIn === 'key' && !headers.has('Authorization') && !Object.values(tool.headers ?? {}).some(field => field.secret) && !tool.credentialQuery?.length) {
    if (!secrets.key) throw new ConnectionProblem({ status: 'needs-key' })
    headers.set('Authorization', `Bearer ${secrets.key}`)
  }
  if (tool.signIn === 'browser') {
    if (!oauth) throw new ConnectionProblem({ status: 'needs-sign-in' })
    headers.set('Authorization', `Bearer ${oauth.tokens.access_token}`)
  }
  const url = new URL(tool.url!)
  for (const field of tool.credentialQuery ?? []) url.searchParams.set(field, storedValue(secrets, `query:${field}`))
  return new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } })
}

function updatedActions(tool: ToolRecord, knownActions: ActionInfo[] | undefined): ToolRecord {
  if (!tool.knownActions || !knownActions) return { ...tool, knownActions }
  const actions = { ...tool.actions }
  const earlier = new Set(tool.knownActions.map(action => action.name))
  const current = new Set(knownActions.map(action => action.name))
  for (const name of earlier) if (!current.has(name) && !Object.hasOwn(actions, name)) Object.defineProperty(actions, name, { value: {}, writable: true, enumerable: true, configurable: true })
  for (const action of knownActions) {
    if (!earlier.has(action.name) && !Object.hasOwn(actions, action.name)) {
      Object.defineProperty(actions, action.name, { value: { isNew: true }, writable: true, enumerable: true, configurable: true })
    }
  }
  return { ...tool, knownActions, actions }
}

function connectionDetails({ kind, url, headers, command, args, env, signIn, oauthClient, credentialArgs, credentialQuery }: ToolRecord) {
  return JSON.stringify({ kind, url, headers, command, args, env, signIn, oauthClient, credentialArgs, credentialQuery })
}

export function createToolHost(store: ToolStore, secrets: ToolSecrets) {
  const connections = new Map<string, Connection>()
  const testing = new Map<string, Promise<ToolTestResult>>()
  const cancelTests = new Map<string, () => void>()
  const drafts = new Set<Connection>()
  const closing = new Set<Promise<void>>()
  const health = new Map<string, ToolHealth>()
  const icons = new Map<string, string>()
  const listeners = new Set<() => void>()
  const mutations = new KeyedLock()
  let stopped = false
  let unwatch: (() => void) | undefined

  function withIcon(tool: ToolRecord) {
    const icon = icons.get(tool.id)
    return icon ? { ...tool, icon } : tool
  }

  function notify() {
    for (const listener of listeners) listener()
  }

  function rememberFailure(id: string, key?: NonNullable<ToolHealth['reason']>['key']) {
    try { store.setLastFailure(id, key) }
    catch { log.warn('Could not save the External tools connection status') }
  }

  function updateHealth(id: string, value: ToolHealth) {
    health.set(id, value)
    if (value.status !== 'connecting') rememberFailure(id, value.status === 'not-working' ? value.reason?.key : undefined)
    notify()
  }

  function close(connection: Connection): Promise<void> {
    if (connection.closed) return connection.closing ?? Promise.resolve()
    connection.closed = true
    clearTimeout(connection.idle)
    connection.abort.abort()
    if (connections.get(connection.tool.id) === connection) connections.delete(connection.tool.id)
    const task = connection.client.close().catch(() => {})
    connection.closing = task
    closing.add(task)
    void task.finally(() => closing.delete(task))
    return task
  }

  function start(tool: ToolRecord, draftSecrets?: Record<string, string>, temporary = false): Connection {
    const client = new Client({ name: BRAND.name, version: '1' }, { capabilities: externalToolCapabilities })
    const abort = new AbortController()
    const connection: Connection = { tool, client, abort, work: 0, closed: false, ready: connect() }
    client.onclose = () => {
      if (connection.closed || !connections.has(tool.id) || connections.get(tool.id) !== connection) return
      const transport = connection.transport
      if (transport && optimizationCaptureActive()) {
        const stderrTail = safeServerErrorText(connection.stderr?.toString('utf8'), connection.credentials ?? [], homedir())
        connection.exit = { exitCode: transport.exitCode, signal: transport.signal, stderrTail }
        recordJournalEvent(mcpServerExitEvent(tool.id, transport.exitCode, transport.signal, stderrTail), stderrTail ? { stderrTail } : undefined)
      }
      // A failure during initialize is reported by connect() with the actual cause.
      if (health.get(tool.id)?.status === 'connecting') return
      void close(connection)
      updateHealth(tool.id, connectionFailure(tool, undefined, false))
    }
    return connection

    async function connect(): Promise<ToolTestResult> {
      const saved = await (temporary && !store.get(tool.id) ? {} : secrets.values(tool.id))
      const credentials = { ...saved, ...draftSecrets }
      const oauth = await loadOAuth(tool, credentials, temporary, abort.signal)
      const credentialValues = [
        ...Object.values(credentials).filter((value): value is string => typeof value === 'string' && value.length > 0),
        ...oauthSecrets(oauth),
      ]
      connection.credentials = credentialValues
      connection.oauthExpiresAt = oauth?.expiresAt
      if (abort.signal.aborted) throw new ConnectionProblem({ status: 'off' })
      if (!temporary) client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        if (!connection.closed && connections.get(tool.id) === connection && health.get(tool.id)?.status === 'connected') {
          void test(tool, undefined, true).catch(() => {})
        }
      })
      const timeout = AbortSignal.timeout(CONNECT_TIMEOUT_MS)
      const signal = AbortSignal.any([abort.signal, timeout])
      let safeActions: ActionInfo[]
      let stage: ToolFailureDiagnostic['stage'] = 'initialize'
      try {
        const transport = openTransport(tool, credentials, oauth)
        if (transport instanceof JournalStdioTransport) {
          connection.transport = transport
          transport.stderr?.on('data', (chunk: Buffer) => {
            const limit = 8192
            const tail = Buffer.isBuffer(chunk) ? chunk.subarray(-limit) : Buffer.from(chunk).subarray(-limit)
            connection.stderr = Buffer.concat([connection.stderr?.subarray(Math.max(0, connection.stderr.length + tail.length - limit)) ?? Buffer.alloc(0), tail])
          })
        }
        connection.elicit = connectElicitation(client, transport, tool.kind === 'program')
        await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, signal })
        connection.connectedAt = performance.now()
        stage = 'discover'
        safeActions = await discover(connection, signal)
      } catch (error) {
        if (abort.signal.aborted || error instanceof ConnectionProblem) throw error
        const cause = timeout.aborted ? timeout.reason : error
        const diagnostic = boundaryFailure(tool, stage, cause, credentialValues)
        throw new ConnectionProblem(failedHealth(tool, cause, diagnostic, true), diagnostic, undefined, cause)
      }
      const account = oauth && redact(oauthAccount(oauth), credentialValues)
      return { actions: safeActions, health: { status: 'connected', actionCount: safeActions.length, ...(account ? { account } : {}) } }
    }
  }

  async function discover(connection: Connection, signal: AbortSignal) {
    let cursor: string | undefined
    const seen = new Set<string>()
    const actions: ActionInfo[] = []
    do {
      const result = await connection.client.listTools({ cursor }, { timeout: CONNECT_TIMEOUT_MS, signal })
      actions.push(...result.tools.map(({ name, title, description, inputSchema, annotations }) => ({
        name, title: title ?? annotations?.title, description, inputSchema, hints: annotations,
      })))
      cursor = result.nextCursor
      if (cursor && seen.has(cursor)) throw new Error(englishT('externalTools:toolHost.repeatedCursor'))
      if (cursor) seen.add(cursor)
    } while (cursor)
    return redact(actions, connection.credentials ?? [])
  }

  async function loadOAuth(tool: ToolRecord, credentials: Record<string, string>, temporary: boolean, signal: AbortSignal) {
    const current = readOAuthSession(credentials[OAUTH_SESSION])
    if (tool.signIn !== 'browser' || !current || !tool.url || current.expiresAt === undefined || current.expiresAt > Date.now()) {
      return current
    }
    try {
      const refreshed = await refreshOAuth({ url: tool.url, name: tool.name, google: tool.addedBy === 'google-workspace' }, current,
        AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]))
      signal.throwIfAborted()
      if (!temporary) await secrets.set(tool.id, OAUTH_SESSION, JSON.stringify(refreshed))
      return refreshed
    } catch (error) {
      const diagnostic = signal.aborted ? undefined : boundaryFailure(tool, 'refresh', error,
        [...Object.values(credentials), ...oauthSecrets(current)])
      throw new ConnectionProblem({ status: 'needs-sign-in' }, diagnostic)
    }
  }

  function getHealth(id: string): ToolHealth | undefined {
    const tool = store.get(id)
    if (!tool) return undefined
    if (!tool.enabled) return { status: 'off' }
    const issue = store.lastFailure(id)
    return health.get(id) ?? (issue ? { status: 'not-working', reason: issue } : undefined) ?? {
      status: tool.signIn === 'browser' ? 'needs-sign-in' : tool.signIn === 'key' ? 'needs-key' : 'not-working',
      ...(tool.knownActions === undefined ? {} : { actionCount: tool.knownActions.length }),
    }
  }

  async function inspectHealth(id: string): Promise<ToolHealth | undefined> {
    const tool = store.get(id)
    if (!tool?.enabled || health.has(id)) return getHealth(id)
    const credentials = await secrets.values(id)
    if (health.has(id) || !store.get(id)?.enabled) return getHealth(id)

    const oauth = readOAuthSession(credentials[OAUTH_SESSION])
    if (tool.signIn === 'browser' && (!oauth ||
      (oauth.expiresAt !== undefined && oauth.expiresAt <= Date.now() && !oauth.tokens.refresh_token))) {
      return { status: 'needs-sign-in' }
    }

    try {
      fieldValues(tool.headers, credentials, 'header:')
      fieldValues(tool.env, credentials, 'env:')
      for (const index of tool.credentialArgs ?? []) storedValue(credentials, `arg:${index}`)
      for (const field of tool.credentialQuery ?? []) storedValue(credentials, `query:${field}`)
      if (tool.signIn === 'key' && !credentials.key && !tool.credentialQuery?.length && !Object.entries(tool.headers ?? {})
        .some(([name, entry]) => name.toLowerCase() === 'authorization' || entry.secret)) {
        return { status: 'needs-key' }
      }
    } catch (error) {
      if (error instanceof ConnectionProblem) return error.health
      throw error
    }

    const issue = store.lastFailure(id)
    if (issue) return { status: 'not-working', reason: issue }
    if (tool.knownActions === undefined) return tool.addedBy === 'import'
      ? { status: 'not-tried' }
      : getHealth(id)
    const account = oauth && redact(oauthAccount(oauth), oauthSecrets(oauth))
    return { status: 'connected', actionCount: tool.knownActions.length, ...(account ? { account } : {}) }
  }

  function updateAction(id: string, action: string, patch: { setting?: ActionSetting; group?: ActionGroup; movedByUser?: boolean }) {
    return mutations.run(id, async () => {
      const tool = requireTool(id)
      const info = tool.knownActions?.find(item => item.name === action)
      if (!info) throw new MessageError({ key: 'externalTools:errors.missingAction' })
      if (isFigmaWrite(tool, info) && patch.setting !== undefined && patch.setting !== 'off') {
        throw new MessageError({ key: 'externalTools:gallery.figma.readOnly' })
      }
      const record = store.save({ ...tool, actions: {
        ...tool.actions,
        [action]: { ...(Object.hasOwn(tool.actions, action) ? tool.actions[action] : {}), ...patch, isNew: undefined },
      } })
      notify()
      return record
    })
  }

  function requireTool(id: string) {
    const tool = store.get(id)
    if (!tool) throw new MessageError({ key: 'externalTools:errors.missingTool' })
    return tool
  }

  function startSaved(tool: ToolRecord): Connection {
    const connection = start(tool)
    connections.set(tool.id, connection)
    updateHealth(tool.id, { status: 'connecting' })
    connection.ready = connection.ready.then(result => {
      if (!connection.closed && connections.get(tool.id) === connection) {
        const current = store.get(tool.id)
        if (current) store.save(updatedActions(current, result.actions))
        const published = connection.client.getServerVersion()?.icons?.find(icon => {
          if (icon.src.length > 24_000) return false
          const address = URL.parse(icon.src)
          return (address?.protocol === 'https:' && !address.username && !address.password && !address.search && !address.hash)
            || /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(icon.src)
        })?.src
        if (published && redact(published, connection.credentials ?? []) === published) icons.set(tool.id, published)
        else icons.delete(tool.id)
        updateHealth(tool.id, result.health)
      }
      return result
    }).catch((error: unknown) => {
      if (!connection.closed && connections.get(tool.id) === connection) {
        updateHealth(tool.id, error instanceof ConnectionProblem ? error.health : connectionFailure(tool, error, true))
        void close(connection)
      }
      throw new ConnectionProblem(getHealth(tool.id) ?? { status: 'off' }, error instanceof ConnectionProblem ? error.diagnostic : undefined)
    })
    return connection
  }

  async function withConnection<T>(id: string, fn: (connection: Connection) => Promise<T>): Promise<T> {
    const tool = requireTool(id)
    if (stopped || !tool.enabled) throw new ConnectionProblem({ status: 'off' })
    const current = connections.get(id)
    if (current?.oauthExpiresAt && current.oauthExpiresAt <= Date.now()) void close(current)
    const connection = connections.get(id) ?? startSaved(tool)
    clearTimeout(connection.idle)
    connection.work++
    try {
      await connection.ready
      if (connection.closed || !store.get(id)?.enabled) throw new ConnectionProblem({ status: 'off' })
      return await fn(connection)
    } finally {
      connection.work--
      if (!connection.work && !connection.closed) {
        connection.idle = setTimeout(() => void close(connection), IDLE_MS)
        connection.idle.unref()
      }
    }
  }

  function test(record: ToolRecord, credentials?: Record<string, string>, saved = false): Promise<ToolTestResult> {
    const tool = readToolRecord(record)
    if (stopped) return Promise.resolve({ health: { status: 'off' } })
    const key = tool.id
    const pending = testing.get(key)
    if (pending) return pending
    const previous = health.get(key)
    const previousConnection = connections.get(key)
    const task = saved
      ? withConnection(key, async connection => {
        if (connection !== previousConnection || previous?.status !== 'connected') return connection.ready
        const abort = new AbortController()
        cancelTests.set(key, () => { abort.abort(); updateHealth(key, previous) })
        updateHealth(key, { status: 'connecting' })
        try {
          const actions = await discover(connection, AbortSignal.any([abort.signal, connection.abort.signal]))
          const current = store.get(key)
          if (!current?.enabled || connection.closed || abort.signal.aborted) throw new ConnectionProblem({ status: 'off' })
          store.save(updatedActions(current, actions))
          const next = { ...previous, actionCount: actions.length }
          updateHealth(key, next)
          return { actions, health: next }
        } catch (error) {
          if (!abort.signal.aborted && !connection.closed) {
            const diagnostic = boundaryFailure(tool, 'discover', error, connection.credentials ?? [])
            updateHealth(key, failedHealth(tool, error, diagnostic, false))
            void close(connection)
          }
          return { health: getHealth(key) ?? { status: 'off' } }
        }
      }).catch(() => ({ health: getHealth(key) ?? { status: 'off' as const } }))
      : testDraft()
    if (saved && !previousConnection) {
      const connection = connections.get(key)
      if (connection) cancelTests.set(key, () => {
        if (connection.work > 1) return
        void close(connection)
        if (previous) health.set(key, previous)
        else health.delete(key)
        notify()
      })
    }
    testing.set(key, task)
    const clear = () => { testing.delete(key); cancelTests.delete(key) }
    void task.then(clear, clear)
    return task

    async function testDraft(): Promise<ToolTestResult> {
      const connection = start(tool, credentials, true)
      drafts.add(connection)
      cancelTests.set(key, () => { void close(connection) })
      try {
        return await connection.ready
      } catch (error) {
        return { health: error instanceof ConnectionProblem ? error.health : connectionFailure(tool, error, true) }
      } finally {
        await close(connection)
        drafts.delete(connection)
      }
    }
  }

  return {
    list: () => store.list().map(withIcon),
    observeRedactionValues: secrets.observeRedactionValues,
    get: (id: string) => {
      const tool = store.get(id)
      return tool && withIcon(tool)
    },
    icon: (id: string) => icons.get(id),
    health: getHealth,
    inspectHealth,
    setAction(id: string, action: string, setting: ActionSetting) {
      if (!['on', 'ask', 'off'].includes(setting)) throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      return updateAction(id, action, { setting })
    },
    moveAction(id: string, action: string, group: ActionGroup) {
      if (!['reads', 'changes', 'sends'].includes(group)) throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      return updateAction(id, action, { group, movedByUser: true })
    },
    dismissNewActions(id: string) {
      return mutations.run(id, async () => {
        const tool = requireTool(id)
        store.save({ ...tool, actions: Object.fromEntries(Object.entries(tool.actions).map(([name, action]) => [name, { ...action, isNew: undefined }])) })
        notify()
      })
    },
    test,
    cancelTest: (id: string) => cancelTests.get(id)?.(),
    subscribe(listener: () => void) {
      listeners.add(listener)
      unwatch ??= store.watch(() => {
        for (const connection of connections.values()) {
          const current = store.get(connection.tool.id)
          if (!current || !current.enabled || connectionDetails(current) !== connectionDetails(connection.tool)) {
            void close(connection)
            health.delete(connection.tool.id)
          }
        }
        notify()
      })
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          unwatch?.()
          unwatch = undefined
        }
      }
    },
    async savedOAuth(id: string) {
      const value = await secrets.get(id, OAUTH_SESSION)
      return readOAuthSession(value ?? undefined)
    },
    oauthClientSecret: (id: string) => secrets.get(id, OAUTH_CLIENT_SECRET),
    publishHealth: updateHealth,
    saveConnected(tool: ToolRecord, result: ToolTestResult, oauth?: OAuthSession, signal?: AbortSignal, existing = false) {
      const cleaned = readToolRecord({ ...tool, knownActions: result.actions })
      return mutations.run(cleaned.id, async () => {
        signal?.throwIfAborted()
        const current = store.get(cleaned.id)
        if (existing && (!current || connectionDetails(current) !== connectionDetails(tool))) {
          throw new MessageError({ key: 'externalTools:errors.missingTool' })
        }
        const fields = oauth ? {
          [OAUTH_SESSION]: JSON.stringify(oauth),
          ...(cleaned.oauthClient?.hasSecret && oauth.client.client_secret ? { [OAUTH_CLIENT_SECRET]: oauth.client.client_secret } : {}),
        } : {}
        const fieldNames = Object.keys(fields)
        const previous = fieldNames.length ? await secrets.values(cleaned.id) : {}
        if (fieldNames.length) await secrets.setMany(cleaned.id, fields)
        try {
          signal?.throwIfAborted()
          const record = store.save(existing && current ? updatedActions(current, cleaned.knownActions) : cleaned)
          const connection = connections.get(record.id)
          if (connection) void close(connection)
          updateHealth(record.id, result.health)
          return record
        } catch (error) {
          for (const field of fieldNames) {
            if (previous[field]) await secrets.set(cleaned.id, field, previous[field])
            else await secrets.clear(cleaned.id, field)
          }
          throw error
        }
      })
    },
    addDrafts(drafts: ToolDraftSave[]) {
      if (!Array.isArray(drafts) || !drafts.length) throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      const records = drafts.map(({ record }) => readToolRecord(record))
      if (new Set(records.map(record => record.id)).size !== records.length ||
        drafts.some(draft => !draft.credentials || Object.values(draft.credentials).some(value => typeof value !== 'string'))) {
        throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      }
      const ids = records.map(record => record.id).sort()
      async function inOrder(index: number): Promise<ToolRecord[]> {
        if (index < ids.length) return mutations.run(ids[index], () => inOrder(index + 1))
        if (ids.some(id => store.get(id))) throw new MessageError({ key: 'externalTools:form.duplicateName' })
        const fields = Object.fromEntries(drafts.filter(draft => Object.keys(draft.credentials).length)
          .map(draft => [draft.record.id, draft.credentials]))
        await secrets.addMany(fields)
        try {
          const added = store.addMany(records)
          notify()
          return added
        } catch (error) {
          if (Object.keys(fields).length) await secrets.removeMany(Object.keys(fields))
          throw error
        }
      }
      return mutations.run('\0drafts', () => inOrder(0))
    },
    saveDraft(input: ToolRecord, fields: Record<string, string>, clear: string[], existing: boolean) {
      const tool = readToolRecord(input)
      if (Object.values(fields).some(value => typeof value !== 'string') || !Array.isArray(clear) || clear.some(key => typeof key !== 'string')) {
        throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      }
      return mutations.run('\0drafts', async () => mutations.run(tool.id, async () => {
        const current = store.get(tool.id)
        if (existing !== !!current) throw new MessageError({ key: existing ? 'externalTools:errors.missingTool' : 'externalTools:form.duplicateName' })
        if (store.list().some(record => record.id !== tool.id && record.name.toLocaleLowerCase() === tool.name.toLocaleLowerCase())) {
          throw new MessageError({ key: 'externalTools:form.duplicateName' })
        }
        const previous = await secrets.values(tool.id)
        const removed = new Set(clear)
        if (current && (current.url !== tool.url || current.signIn !== tool.signIn || current.oauthClient?.clientId !== tool.oauthClient?.clientId)) {
          removed.add(OAUTH_SESSION)
        }
        try {
          if (Object.keys(fields).length) await secrets.setMany(tool.id, fields)
          for (const key of removed) await secrets.clear(tool.id, key)
          // The action settings are shared by every window. Preserve edits by other
          // windows while the connection editor was open.
          const record = store.save(current ? {
            ...tool, actions: current.actions,
            knownActions: connectionDetails(current) === connectionDetails(tool) ? current.knownActions : undefined,
          } : tool)
          const connection = connections.get(record.id)
          if (connection) void close(connection)
          if (connectionDetails(current ?? tool) !== connectionDetails(tool) || removed.size || Object.keys(fields).length) rememberFailure(record.id)
          health.delete(record.id)
          notify()
          return record
        } catch (error) {
          for (const key of new Set([...Object.keys(fields), ...removed])) {
            if (previous[key]) await secrets.set(tool.id, key, previous[key])
            else await secrets.clear(tool.id, key)
          }
          throw error
        }
      }))
    },
    save(input: ToolRecord) {
      const cleaned = readToolRecord(input)
      return mutations.run(cleaned.id, async () => {
        const previous = store.get(cleaned.id)
        const record = store.save(cleaned)
        if (previous && connectionDetails(previous) !== connectionDetails(cleaned)) rememberFailure(record.id)
        const connection = connections.get(record.id)
        if (connection) void close(connection)
        health.delete(record.id)
        notify()
        return record
      })
    },
    setEnabled(id: string, enabled: boolean) {
      if (typeof enabled !== 'boolean') throw new MessageError({ key: 'externalTools:errors.invalidTool' })
      return mutations.run(id, async () => {
        const record = store.save({ ...requireTool(id), enabled })
        const connection = connections.get(id)
        if (!enabled && connection) void close(connection)
        if (!enabled) health.delete(id)
        notify()
        return record
      })
    },
    remove(id: string) {
      return mutations.run(id, async () => {
        const previous = store.get(id)
        if (!previous) return
        store.remove(id)
        const connection = connections.get(id)
        if (connection) void close(connection)
        try {
          await secrets.remove(id)
        } catch (error) {
          if (!store.get(id)) store.save(previous)
          throw error
        } finally {
          health.delete(id)
          notify()
        }
      })
    },
    secretStatus: (id: string) => secrets.status(requireTool(id).id),
    setSecret(id: string, field: string, value: string) {
      return mutations.run(id, async () => {
        requireTool(id)
        if (typeof field !== 'string' || typeof value !== 'string' || !field || !value) {
          throw new MessageError({ key: 'externalTools:errors.invalidTool' })
        }
        await secrets.set(id, field, value)
        const connection = connections.get(id)
        if (connection) void close(connection)
        health.delete(id)
        rememberFailure(id)
        notify()
      })
    },
    clearSecret(id: string, field: string) {
      return mutations.run(id, async () => {
        requireTool(id)
        await secrets.clear(id, field)
        const connection = connections.get(id)
        if (connection) void close(connection)
        health.delete(id)
        rememberFailure(id)
        notify()
      })
    },
    async sourceResources(id: string) {
      return withConnection(id, async connection => {
        const resources: Array<{ id: string; name: string }> = []
        if (!connection.client.getServerCapabilities()?.resources) return resources
        const cursors = new Set<string>()
        let cursor: string | undefined
        do {
          const page = await connection.client.listResources({ cursor }, { timeout: CONNECT_TIMEOUT_MS, signal: connection.abort.signal }).catch(error => {
            if (!connection.closed) {
              const diagnostic = boundaryFailure(connection.tool, 'resources', error, connection.credentials ?? [])
              updateHealth(id, failedHealth(connection.tool, error, diagnostic, false))
              void close(connection)
            }
            throw error
          })
          for (const resource of page.resources) resources.push({ id: resource.uri, name: resource.title || resource.name || resource.uri })
          cursor = page.nextCursor
          if (cursor && cursors.has(cursor)) throw new Error(englishT('extensions:mcpSources.repeatedCursor'))
          if (cursor) cursors.add(cursor)
        } while (cursor)
        return resources
      })
    },
    async containsCredential(id: string, args: Record<string, unknown>) {
      const credentials = await secrets.values(id)
      const values = [...Object.values(credentials), ...oauthSecrets(readOAuthSession(credentials[OAUTH_SESSION]))]
      return JSON.stringify(args) !== JSON.stringify(redact(args, values.filter(Boolean)))
    },
    async call(id: string, action: string, args: Record<string, unknown>, beforeSend: () => void,
      ask?: Parameters<NonNullable<Connection['elicit']>>[0], signal?: AbortSignal,
      onToolFailure?: (diagnostic: ToolFailureDiagnostic) => void, dataSource?: boolean) {
      return withConnection(id, async connection => {
        if (connection.closed) throw new ConnectionProblem({ status: 'off' })
        if (isFigmaWrite(connection.tool, { name: action, inputSchema: { type: 'object' } })) {
          throw new MessageError({ key: 'externalTools:gallery.figma.readOnly' })
        }
        signal?.throwIfAborted()
        beforeSend()
        const reused = (connection.sentCalls ?? 0) > 0
        connection.sentCalls = (connection.sentCalls ?? 0) + 1
        const recordFailure = (diagnostic: ToolFailureDiagnostic, healthAfter: string, cause?: unknown, upstream?: { message?: string; data?: unknown }) => {
          if ((!onToolFailure && !dataSource) || !optimizationCaptureActive()) return
          try {
            rememberMcpCallFailure({
              tool: connection.tool, diagnostic, action, args, credentials: connection.credentials ?? [], home: homedir(), reused,
              ageMs: connection.connectedAt === undefined ? undefined : Math.max(0, performance.now() - connection.connectedAt),
              healthAfter, exit: connection.exit, cause, upstream,
            })
            if (dataSource) {
              const evidence = takeMcpCallFailure(diagnostic.reference)
              if (evidence) recordJournalEvent({
                kind: 'mcp.fail',
                data: { tool: id, phase: 'data-source', code: evidence.error.code,
                  message: safeServerErrorText(upstream?.message ?? (cause instanceof Error ? cause.message : undefined),
                    connection.credentials ?? [], homedir()) ?? '', error: evidence.error },
              }, evidence.details)
            }
          } catch { /* Journal evidence cannot affect the tool's result. */ }
        }
        const settled = new AbortController()
        const callSignal = signal ? AbortSignal.any([connection.abort.signal, signal]) : connection.abort.signal
        let declined = false
        const trackedAsk: typeof ask = ask && (async (...input) => {
          const answer = await ask(...input)
          declined ||= answer.action === 'decline'
          return answer
        })
        try {
          const result = await connection.elicit!(trackedAsk, AbortSignal.any([callSignal, settled.signal]), () => connection.client.callTool({ name: action, arguments: args }, undefined, {
            signal: callSignal, onprogress: () => {}, resetTimeoutOnProgress: true,
          }))
          if (result.isError && !declined && !signal?.aborted) {
            const diagnostic = recordToolFailure(connection.tool, 'call', undefined, connection.credentials ?? [], action, result)
            recordFailure(diagnostic, dataSource ? 'not-working' : 'connected', undefined, { message: serverErrorText(result.content), data: result })
            onToolFailure?.(diagnostic)
            if (dataSource && !connection.closed) {
              updateHealth(id, failedHealth(connection.tool, undefined, diagnostic, false))
              void close(connection)
            }
          }
          const safe = redact(result, connection.credentials ?? [])
          if (result.isError && Array.isArray(safe.content)) {
            const text = safeServerErrorText(serverErrorText(safe.content), connection.credentials ?? [], homedir())
            if (text) {
              safe.content = safe.content.map(item => item.type === 'text' ? {
                ...item, text: safeServerErrorText(item.text, connection.credentials ?? [], homedir()) ?? ''
              } : item)
            }
          }
          return safe
        } catch (error) {
          if (signal?.aborted || declined || !store.get(id)?.enabled || stopped) throw error
          const diagnostic = recordToolFailure(connection.tool, 'call', error, connection.credentials ?? [], action)
          const keepsConnection = !dataSource && (diagnostic.kind === 'response' || diagnostic.kind === 'protocol')
          recordFailure(diagnostic, keepsConnection ? 'connected' : 'not-working', error,
            error instanceof McpError ? { message: error.message.replace(/^MCP error -?\d+:\s*/, ''), data: error.data } : undefined)
          if (keepsConnection) {
            const upstream = diagnostic.kind === 'protocol' && error instanceof McpError
              ? safeServerErrorText(error.message.replace(/^MCP error -?\d+:\s*/, ''), connection.credentials ?? [], homedir())
              : undefined
            throw new ConnectionProblem({ status: 'not-working', reason: diagnosticReason(diagnostic) }, diagnostic, upstream, error)
          }
          if (!connection.closed) {
            updateHealth(id, failedHealth(connection.tool, error, diagnostic, false))
            void close(connection)
          }
          throw new ConnectionProblem(getHealth(id) ?? { status: 'off' }, diagnostic)
        } finally {
          settled.abort()
        }
      })
    },
    async dispose() {
      stopped = true
      unwatch?.()
      unwatch = undefined
      for (const connection of [...connections.values(), ...drafts]) void close(connection)
      await Promise.all(closing)
    },
  }
}

function boundaryFailure(tool: ToolRecord, stage: ToolFailureDiagnostic['stage'], cause: unknown, credentials: readonly string[]) {
  const diagnostic = recordToolFailure(tool, stage, cause, credentials)
  if (optimizationCaptureActive()) {
    const { event, details } = mcpFailureEvent(tool, diagnostic, cause, credentials, homedir())
    recordJournalEvent(event, details)
  }
  return diagnostic
}

function failedHealth(tool: ToolRecord, error: unknown, diagnostic: ToolFailureDiagnostic, starting: boolean): ToolHealth {
  const health = connectionFailure(tool, error, starting)
  if (health.status !== 'not-working' || (tool.galleryId === 'figma' && health.reason?.key === 'externalTools:health.figmaClosed') ||
    health.reason?.key === 'externalTools:health.signInRefused' || diagnostic.kind === 'network' ||
    (tool.kind === 'program' && diagnostic.kind === 'unknown')) return health
  return { status: 'not-working', reason: diagnosticReason(diagnostic) }
}

export const externalToolHost = createToolHost(createToolStore(), createToolSecrets())
