import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  resolve: vi.fn(),
}))

vi.mock('electron', () => ({ app: { getPath: vi.fn(() => '/tmp') } }))
vi.mock('../../main/runtime/runtimeManager', () => ({
  runtimes: { resolve: h.resolve },
}))

import { deleteSession, listSessions, loadSessionTranscript, readSessionTranscript } from './sessionFiles'
import { chatEventsSuffix, failureEvent } from './chatEvents'
import { formatLocator } from '../../shared/runtimeLocator'
import { withReleaseBriefMarker } from '../../shared/releaseBriefMarker'
import type { Runtime } from '../../main/runtime/types'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName
const TEST_AGENT_DIR = BRAND.pinned.agentDirName

const norm = (value: string): string => value.replace(/\\/g, '/')

function runtimeWithFiles(files: Record<string, string>, id = 'local'): Runtime {
  const normalizedFiles = new Map(Object.entries(files).map(([filePath, content]) => [norm(filePath), content]))
  return {
    id,
    file: {
      readFile: vi.fn(async (filePath: string) => {
        const content = normalizedFiles.get(norm(filePath))
        if (content == null) throw Object.assign(new Error(`missing: ${filePath}`), { code: 'ENOENT' })
        return content
      }),
      readDir: vi.fn(async () => [...normalizedFiles.keys()].map((filePath) => ({
        name: filePath.slice(filePath.lastIndexOf('/') + 1),
        path: filePath,
        isDirectory: false,
      }))),
      remove: vi.fn(async () => {}),
    },
  } as unknown as Runtime
}

const sessionPath = `/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--/session.jsonl`

beforeEach(() => {
  h.resolve.mockReset()
})

describe(loadSessionTranscript, () => {
  it('restores the provider of a tool-only reply despite a later unused selection with the same model ID', async () => {
    const transcript = [
      { type: 'model_change', provider: 'remote', modelId: 'shared-id' },
      { type: 'message', message: { role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'call', name: 'read', arguments: {} }] } },
      { type: 'model_change', provider: 'local', modelId: 'shared-id' },
      { type: 'message', message: { role: 'assistant', provider: 'local', model: 'shared-id', stopReason: 'error', content: [] } },
    ].map(entry => JSON.stringify(entry)).join('\n')
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))
    const result = await readSessionTranscript(sessionPath, { scopeId: 'test' })
    expect(result.lastRespondingModel).toStrictEqual({ provider: 'remote', model: 'shared-id' })
    expect(result.messages).toMatchObject([{ type: 'tool', name: 'read' }])
  })
  // Always-On Server (T-I-23.2.08): a joined screen's chat opened in the server's window during its first turn.
  it('a chat in its first turn, with no session file yet, is read from the running chat; with none running, a missing file is still an error', async () => {
    h.resolve.mockReturnValue(runtimeWithFiles({}))
    const running = vi.fn(async () => [
      { role: 'user', content: [{ type: 'text', text: 'Say you are ready' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Ready.' }], stopReason: 'stop' },
    ])
    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' }, running)).resolves.toMatchObject([
      { type: 'user', text: 'Say you are ready' },
      { type: 'assistant', text: 'Ready.' },
    ])
    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' }, async () => null)).rejects.toThrow('missing')
    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' })).rejects.toThrow('missing')
  })
  it('restores a recorded assistant failure even when the response has no text', async () => {
    const error = 'Model output contains an unrecoverable tool call. Previously delivered tool calls must not be executed again on retry.'
    const transcript = JSON.stringify({ type: 'message', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: error } })
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))
    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' })).resolves.toStrictEqual([
      expect.objectContaining({ type: 'system', kind: 'error', text: error }),
    ])
  })
  it('restores the diagnostic reference on a failed external tool activity', async () => {
    const diagnostic = { stage: 'call', kind: 'http', httpStatus: 404, reference: 'fixture-reference' }
    const activity = { toolId: 'sample', service: 'Sample', action: 'read_sample', via: 'tool', outcome: 'failed', diagnostic }
    const transcript = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'sample_read_sample', arguments: {} }] },
      { role: 'toolResult', toolCallId: 'call-1', content: [{ type: 'text', text: 'TOOL_FAILED' }], details: { externalTool: activity } },
    ].map(message => JSON.stringify({ type: 'message', message })).join('\n')
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))
    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' })).resolves.toMatchObject([
      { type: 'tool', name: 'sample_read_sample', status: 'error', externalTool: activity },
    ])
  })
  it('replays persisted messages while tolerating malformed and unknown entries', async () => {
    const transcript = [
      '{not-json',
      JSON.stringify({ type: 'model_change', modelId: 'model-before-message' }),
      JSON.stringify({
        type: 'message',
        id: 'user-entry',
        timestamp: '2026-07-15T10:00:00.000Z',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image', data: 'ignored' }] },
      }),
      JSON.stringify({
        type: 'message',
        id: 'reply-entry',
        timestamp: '2026-07-15T10:01:00.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'reasoning' },
            { type: 'text', text: 'answer' },
          ],
          usage: { input: 7, output: 3, cacheRead: 'bad', cacheWrite: 2, cost: { total: 0.04 } },
          stopReason: 'stop',
        },
      }),
      JSON.stringify({ type: 'compaction' }),
      JSON.stringify({ type: 'message', message: { role: 'toolResult', toolCallId: 'orphan', content: 'ignored' } }),
      JSON.stringify({ type: 'message', message: { role: 'bashExecution', command: 'npm test' } }),
      JSON.stringify({ type: 'future_entry', value: 1 }),
    ].join('\n')
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))

    const messages = await loadSessionTranscript(sessionPath, { scopeId: 'test' })

    expect(messages).toHaveLength(4)
    expect(messages[0]).toMatchObject({
      type: 'user', text: 'hello', entryId: 'user-entry', createdAt: Date.parse('2026-07-15T10:00:00.000Z'),
    })
    expect(messages[1]).toMatchObject({
      type: 'assistant',
      text: 'answer',
      // T-U-029: a reply keeps its transcript entry, so search can open the chat at it.
      entryId: 'reply-entry',
      thinking: 'reasoning',
      model: 'model-before-message',
      streaming: false,
      stopReason: 'stop',
      usage: { input: 7, output: 3, cacheRead: 0, cacheWrite: 2, total: 0.04 },
    })
    expect(messages[2]).toMatchObject({ type: 'system', text: 'Context compacted.', kind: 'info' })
    expect(messages[3]).toMatchObject({ type: 'system', text: 'bash: npm test', kind: 'info' })
  })

  it('merges persisted tool results into the matching call', async () => {
    const transcript = [
      JSON.stringify({
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'a.ts' } }],
        },
      }),
      JSON.stringify({
        type: 'message', id: 'entry-page',
        message: {
          role: 'toolResult',
          toolCallId: 'call-1',
          content: [{ type: 'text', text: 'completed' }],
        },
      }),
    ].join('\n')
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))

    const messages = await loadSessionTranscript(sessionPath, { scopeId: 'test' })

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      type: 'tool', entryId: 'entry-page',
      toolCallId: 'call-1',
      name: 'read',
      args: { path: 'a.ts' },
      status: 'success',
      result: 'completed',
    })
  })

  it('records failed tool results as errors with a stable fallback message', async () => {
    const transcript = [
      JSON.stringify({
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'failed', name: 'bash', arguments: {} }] },
      }),
      JSON.stringify({
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'failed', content: [], isError: true },
      }),
    ].join('\n')
    h.resolve.mockReturnValue(runtimeWithFiles({ [sessionPath]: transcript }))

    await expect(loadSessionTranscript(sessionPath, { scopeId: 'test' })).resolves.toMatchObject([{
      type: 'tool', toolCallId: 'failed', status: 'error', error: 'Tool reported an error', result: undefined,
    }])
  })
})

describe('session listing and deletion safety', () => {
  it('T-U-3b.1.26 summarizes valid files, ignores unreadable/invalid sessions, and sorts newest first', async () => {
    const dir = `/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--`
    const files = {
      [`${dir}/older.jsonl`]: [
        JSON.stringify({ type: 'session', id: 'older', cwd: '/work', timestamp: '2026-07-14T09:00:00Z' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: '  First\n prompt  ' } }),
        JSON.stringify({ type: 'model_change', provider: 'openai', modelId: 'old-model' }),
        JSON.stringify({ type: 'session_info', name: 'First name' }),
        JSON.stringify({ type: 'session_info', name: 'Renamed session' }),
        JSON.stringify({ type: 'message', message: { role: 'assistant', content: [] } }),
      ].join('\n'),
      [`${dir}/newer.jsonl`]: [
        JSON.stringify({ type: 'session', id: 'newer', cwd: '/work', timestamp: '2026-07-15T09:00:00Z' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: 'Newest prompt' } }),
      ].join('\n'),
      [`${dir}/invalid.jsonl`]: JSON.stringify({ type: 'message', message: { role: 'user', content: 'no header' } }),
    }
    const runtime = runtimeWithFiles(files)
    h.resolve.mockReturnValue(runtime)

    const sessions = await listSessions('/work', { scopeId: 'test' })

    expect(sessions.map((session) => session.id)).toStrictEqual(['newer', 'older'])
    expect(sessions[0]).toMatchObject({ title: 'Newest prompt', named: false, messageCount: 1 })
    expect(sessions[1]).toMatchObject({
      title: 'Renamed session', named: true, messageCount: 2, lastModel: { provider: 'openai', model: 'old-model' },
    })
  })

  it('T-U-3b.1.27 ignores the legacy sessionName key', async () => {
    const dir = `/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--`
    h.resolve.mockReturnValue(runtimeWithFiles({
      [`${dir}/legacy.jsonl`]: [
        JSON.stringify({ type: 'session', id: 'legacy', cwd: '/work', timestamp: '2026-07-15T09:00:00Z' }),
        JSON.stringify({ type: 'session_info', sessionName: 'Legacy name' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: 'First prompt' } }),
      ].join('\n'),
    }))

    await expect(listSessions('/work', { scopeId: 'test' })).resolves.toMatchObject([{
      title: 'First prompt', named: false,
    }])
  })

  it('rejects reads and deletes outside the pi sessions directory before resolving a runtime', async () => {
    await expect(loadSessionTranscript('/work/notes.jsonl', { scopeId: 'test' })).rejects.toThrow('not a pi session file')
    await expect(deleteSession(`/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/readme.txt`, { scopeId: 'test' })).rejects.toThrow('not a pi session file')
    expect(h.resolve).not.toHaveBeenCalled()
  })

  it('routes a remote delete to its owning runtime using the decoded host path', async () => {
    const remotePath = `/srv/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--srv-work--/remote.jsonl`
    const runtime = runtimeWithFiles({}, 'server-1')
    h.resolve.mockReturnValue(runtime)

    await deleteSession(formatLocator({ runtimeId: 'server-1', path: remotePath }), { scopeId: 'test' })

    expect(h.resolve).toHaveBeenCalledWith('server-1')
    expect(runtime.file.remove).toHaveBeenCalledWith(remotePath, { scopeId: 'test' })
    // The chat events sidecar goes with it.
    expect(runtime.file.remove).toHaveBeenCalledWith(`${remotePath}.events.jsonl`, { scopeId: 'test' })
  })
})

describe('chat titles skip release briefs (Artifacts REQ-029.8)', () => {
  const dir = `/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--`
  const brief = withReleaseBriefMarker('artifact', 'art_1a2b3c', 'review-released\nartifact: art_1a2b3c  (Launch checklist)\nnote:     Ravi confirmed')
  const file = (id: string, ...messages: unknown[]) => [
    JSON.stringify({ type: 'session', id, cwd: '/work', timestamp: '2026-11-12T10:00:00Z' }),
    ...messages.map((content) => JSON.stringify({ type: 'message', message: { role: 'user', content } })),
  ].join('\n')

  it('T-U-062 an unnamed chat that starts with a brief is titled from the next real user message', async () => {
    h.resolve.mockReturnValue(runtimeWithFiles({
      [`${dir}/after.jsonl`]: file('after', [{ type: 'text', text: brief }], 'Add a column for owners'),
      [`${dir}/string.jsonl`]: file('string', brief, brief, 'Sort by due date'),
    }))
    const byId = Object.fromEntries((await listSessions('/work', { scopeId: 'test' })).map((session) => [session.id, session.title]))
    expect(byId.after).toBe('Add a column for owners')
    expect(byId.string).toBe('Sort by due date')
  })

  it('T-U-062 a chat with only briefs gets the default title; a typed message that mentions review-released is still its title', async () => {
    h.resolve.mockReturnValue(runtimeWithFiles({
      [`${dir}/only.jsonl`]: file('only', brief),
      [`${dir}/typed.jsonl`]: file('typed', 'What does review-released mean?'),
    }))
    const sessions = await listSessions('/work', { scopeId: 'test' })
    const byId = Object.fromEntries(sessions.map((session) => [session.id, session]))
    expect(byId.only).toMatchObject({ title: 'New chat', named: false, messageCount: 1 })
    expect(byId.only.title).not.toContain('cate-release-brief')
    expect(byId.typed.title).toBe('What does review-released mean?')
  })
})

describe('chat titles ignore context blocks (REQ-038)', () => {
  const dir = `/work/${TEST_PROJECT_DIR}/${TEST_AGENT_DIR}/sessions/--work--`
  const envelope = { capturedAt: '2026-09-22T10:00:00.000Z', path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'card', id: 'k-1', label: 'Alpha' }], rendering: { windowId: 1, panel: null, location: null } }
  const block = `<cate-context ref="card:k-1" capturedAt="2026-09-22T10:00:00.000Z">\nContext: framing line\n${JSON.stringify(envelope)}\n</cate-context>`

  it('T-U-054 summarizeFile strips blocks before the 64-character cut, and a token-only first message is titled from the token text', async () => {
    const longTyped = `Please look at @context[card:k-1 "Alpha"] and tell me what blocks it, in detail, with every relation listed`
    h.resolve.mockReturnValue(runtimeWithFiles({
      [`${dir}/typed.jsonl`]: [
        JSON.stringify({ type: 'session', id: 'typed', cwd: '/work', timestamp: '2026-09-22T10:00:00Z' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: `${longTyped}\n\n${block}` }] } }),
      ].join('\n'),
      [`${dir}/token-only.jsonl`]: [
        JSON.stringify({ type: 'session', id: 'token-only', cwd: '/work', timestamp: '2026-09-22T09:00:00Z' }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: `@context[card:k-1 "Alpha"]\n\n${block}` } }),
      ].join('\n'),
    }))
    const sessions = await listSessions('/work', { scopeId: 'test' })
    const byId = Object.fromEntries(sessions.map((session) => [session.id, session.title]))
    expect(byId.typed).toBe(`${longTyped.slice(0, 64)}…`)
    expect(byId.typed).not.toContain('cate-context')
    expect(byId['token-only']).toBe('@context[card:k-1 "Alpha"]')
    // The transcript itself keeps the full prompted text (the thread strips it on render).
    const transcript = await loadSessionTranscript(`${dir}/token-only.jsonl`, { scopeId: 'test' })
    expect(transcript[0]).toMatchObject({ type: 'user', text: `@context[card:k-1 "Alpha"]\n\n${block}` })
  })
})

// Always-On Server (phase 23 sub-phase 2) REQ-018 AC1, AC2, AC3; BUG-11.
// Test Plan: always-on-server §4.4.4
describe('T-U-23.2.17 a failed chat keeps its clear message and its model after a restart', () => {
  const homeModel = { provider: 'custom-openai-home', model: 'qwen-local' }
  const place = { server: 'me@home-mac', address: 'http://192.168.1.20:8000' }
  const line = (entry: unknown) => JSON.stringify(entry)
  const user = (id: string, at: string, text: string) => line({ type: 'message', id, timestamp: at, message: { role: 'user', content: [{ type: 'text', text }] } })
  const failedTry = (id: string, at: string, errorMessage = 'Connection error.') => line({
    type: 'message', id, timestamp: at,
    message: { role: 'assistant', content: [], stopReason: 'error', errorMessage, ...homeModel, timestamp: Date.parse(at) - 500 },
  })
  const sidecarEntry = (id: string, event: unknown) => line({ type: 'custom', id, timestamp: (event as { at: string }).at, customType: 'cate.chatEvent', data: event })

  async function load(transcript: string[], sidecar: string[] = []) {
    h.resolve.mockReturnValue(runtimeWithFiles({
      [sessionPath]: transcript.join('\n') + '\n',
      ...(sidecar.length ? { [sessionPath + chatEventsSuffix]: sidecar.join('\n') + '\n' } : {}),
    }))
    return loadSessionTranscript(sessionPath, { scopeId: 'test' })
  }

  it('T-U-23.2.17 a remote failure is saved with its code, place and model, and rebuilt as one row, not one per retry', async () => {
    const lastTry = { role: 'assistant', stopReason: 'error', errorMessage: 'Connection error.', ...homeModel, timestamp: Date.parse('2026-12-08T10:00:04.000Z') - 500 }
    const saved = failureEvent({ errorMessage: 'Connection error.', errorPlace: place }, lastTry, '2026-12-08T10:00:05.000Z')
    expect(saved).toStrictEqual({ kind: 'failure', at: '2026-12-08T10:00:05.000Z', code: 'providerUnreachable', place, model: homeModel, messageAt: lastTry.timestamp })

    const rows = await load([
      line({ type: 'session', id: 'chat', cwd: '/work', timestamp: '2026-12-08T09:59:00.000Z' }),
      line({ type: 'model_change', provider: homeModel.provider, modelId: homeModel.model }),
      user('u1', '2026-12-08T10:00:00.000Z', 'hello'),
      failedTry('a1', '2026-12-08T10:00:01.000Z'),
      failedTry('a2', '2026-12-08T10:00:02.000Z'),
      failedTry('a3', '2026-12-08T10:00:03.000Z'),
      failedTry('a4', '2026-12-08T10:00:04.000Z'),
    ], [sidecarEntry('f1', saved)])

    const errors = rows.filter(row => row.type === 'system' && row.kind === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ text: 'Connection error.', failureCode: 'providerUnreachable', failurePlace: place, failingModel: homeModel })
    // The record is never a row of its own.
    expect(rows.some(row => row.type === 'event')).toBe(false)
    expect(rows.map(row => row.type)).toStrictEqual(['user', 'system'])
  })

  it('T-U-23.2.17 a local failure keeps its code and model, with no place (AC3)', async () => {
    const saved = failureEvent({ errorMessage: 'Request timed out.' }, { ...homeModel }, '2026-12-08T10:00:03.000Z')
    const rows = await load([
      user('u1', '2026-12-08T10:00:00.000Z', 'hello'),
      failedTry('a1', '2026-12-08T10:00:01.000Z', 'Request timed out.'),
      failedTry('a2', '2026-12-08T10:00:02.000Z', 'Request timed out.'),
    ], [sidecarEntry('f1', saved)])
    const errors = rows.filter(row => row.type === 'system')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ failureCode: 'providerUnreachable', failingModel: homeModel })
    expect(errors[0]).not.toHaveProperty('failurePlace')
  })

  it('T-U-23.2.17 each failed turn keeps its own row and its own record', async () => {
    const first = failureEvent({ errorMessage: 'Connection error.', errorPlace: place }, homeModel, '2026-12-08T10:00:03.000Z')
    const second = failureEvent({ errorMessage: 'HTTP 401 unauthorized' }, { provider: 'anthropic', model: 'claude' }, '2026-12-08T10:05:03.000Z')
    const rows = await load([
      user('u1', '2026-12-08T10:00:00.000Z', 'one'),
      failedTry('a1', '2026-12-08T10:00:01.000Z'),
      failedTry('a2', '2026-12-08T10:00:02.000Z'),
      user('u2', '2026-12-08T10:05:00.000Z', 'two'),
      failedTry('b1', '2026-12-08T10:05:01.000Z', 'HTTP 401 unauthorized'),
    ], [sidecarEntry('f1', first), sidecarEntry('f2', second)])
    expect(rows.map(row => row.type)).toStrictEqual(['user', 'system', 'user', 'system'])
    expect(rows[1]).toMatchObject({ failureCode: 'providerUnreachable', failurePlace: place, failingModel: homeModel })
    expect(rows[3]).toMatchObject({ failureCode: 'authFailed', failingModel: { provider: 'anthropic', model: 'claude' } })
    expect(rows[3]).not.toHaveProperty('failurePlace')
  })

  it('T-U-23.2.17 a chat saved before failures were recorded still shows one row per failed turn, without details', async () => {
    const rows = await load([
      user('u1', '2026-12-08T10:00:00.000Z', 'hello'),
      failedTry('a1', '2026-12-08T10:00:01.000Z'),
      failedTry('a2', '2026-12-08T10:00:02.000Z'),
    ])
    const errors = rows.filter(row => row.type === 'system')
    expect(errors).toHaveLength(1)
    expect(errors[0]).not.toHaveProperty('failureCode')
    expect(errors[0]).not.toHaveProperty('failingModel')
  })

  it('T-U-23.2.17 a record with no failed turn before it, or after an answer, adds and changes nothing', async () => {
    const stray = failureEvent({ errorMessage: 'Connection error.' }, homeModel, '2026-12-08T10:00:00.500Z')
    const late = failureEvent({ errorMessage: 'Connection error.' }, homeModel, '2026-12-08T10:00:03.000Z')
    const rows = await load([
      user('u1', '2026-12-08T10:00:00.000Z', 'hello'),
      failedTry('a1', '2026-12-08T10:00:01.000Z'),
      line({ type: 'message', id: 'a2', timestamp: '2026-12-08T10:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], stopReason: 'stop' } }),
    ], [sidecarEntry('f0', stray), sidecarEntry('f1', late)])
    expect(rows.map(row => row.type)).toStrictEqual(['user', 'system', 'assistant'])
    expect(rows[1]).not.toHaveProperty('failureCode')
  })

  it('T-U-23.2.17 the record finds its row whatever this computer\'s clock says', async () => {
    const tries = ['2026-12-08T10:00:01.000Z', '2026-12-08T10:00:02.000Z', '2026-12-08T10:00:03.000Z']
    const lastTry = { ...homeModel, timestamp: Date.parse(tries[2]) - 500 }
    // This computer's clock runs behind the server's: stamped before the last retry.
    const behind = failureEvent({ errorMessage: 'Connection error.', errorPlace: place }, lastTry, '2026-12-08T10:00:02.500Z')
    const rows = await load([user('u1', '2026-12-08T10:00:00.000Z', 'hello'), ...tries.map((at, i) => failedTry(`a${i}`, at))], [sidecarEntry('f1', behind)])
    expect(rows.filter(row => row.type === 'system')).toStrictEqual([expect.objectContaining({ failureCode: 'providerUnreachable', failurePlace: place, failingModel: homeModel })])

    // Far behind: stamped before the turn's only failed message, and before its user message.
    const only = { ...homeModel, timestamp: Date.parse('2026-12-08T10:00:01.000Z') - 500 }
    const farBehind = failureEvent({ errorMessage: 'Connection error.', errorPlace: place }, only, '2026-12-08T09:00:00.000Z')
    const single = await load([user('u1', '2026-12-08T10:00:00.000Z', 'hello'), failedTry('a1', '2026-12-08T10:00:01.000Z')], [sidecarEntry('f1', farBehind)])
    expect(single.map(row => row.type)).toStrictEqual(['user', 'system'])
    expect(single[1]).toMatchObject({ failureCode: 'providerUnreachable', failurePlace: place, failingModel: homeModel })
  })

  it('T-U-23.2.17 a record with no message timestamp, landed between retries, stays with the turn\'s row', async () => {
    const between = failureEvent({ errorMessage: 'Connection error.', errorPlace: place }, { ...homeModel }, '2026-12-08T10:00:01.500Z')
    const rows = await load([
      user('u1', '2026-12-08T10:00:00.000Z', 'hello'),
      failedTry('a1', '2026-12-08T10:00:01.000Z'),
      failedTry('a2', '2026-12-08T10:00:02.000Z'),
    ], [sidecarEntry('f1', between)])
    expect(rows.filter(row => row.type === 'system')).toStrictEqual([expect.objectContaining({ failureCode: 'providerUnreachable', failurePlace: place })])
  })

  it('T-U-23.2.17 a custom endpoint\'s failure keeps the endpoint\'s name, so the row names it as it did live', () => {
    const saved = failureEvent({ errorMessage: 'Connection error.' }, { ...homeModel }, '2026-12-08T10:00:00.000Z', { method: 'custom', endpointName: 'Local Mac' })
    expect(saved.model).toStrictEqual({ ...homeModel, method: 'custom', endpointName: 'Local Mac' })
  })

  it('T-U-23.2.17 a failure with no model on its message saves none', () => {
    expect(failureEvent({ errorMessage: 'Connection error.' }, { role: 'assistant' }, '2026-12-08T10:00:00.000Z')).toStrictEqual({
      kind: 'failure', at: '2026-12-08T10:00:00.000Z', code: 'providerUnreachable',
    })
  })
})
