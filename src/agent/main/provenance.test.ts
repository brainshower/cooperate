// Test Plan: provenance-foundations §4.4.2, provenance-foundations §4.4.4
import { afterEach, expect, vi, test } from 'vitest'
import { classifyRead, ProvenanceRecorder } from './provenance'
import type { ReadRecord } from '../../shared/provenance'

const page = { url: 'https://orbit.test/path?q=1', title: 'Orbit', markdown: 'bodysecret' }
const externalTool = {
  action: 'get_message',
  service: 'Orbit',
  toolId: 'mail',
  group: 'reads',
  outcome: 'ok',
  via: 'tool',
}
const classify = (tool: string, args: object, details: object = {}, text = '') =>
  classifyRead('/lab', '/lab/notes', tool, args, details, text)
test('T-U-25.1.14 classifies reads using the effective action group and the actual source', () => {
  for (const tool of ['browser_search', 'browser_read'])
    expect(classify(tool, {}, page)).toStrictEqual({ kind: 'web', url: page.url, title: page.title })
  for (const tool of ['workspace_outline', 'workspace_read', 'media_transcript', 'pptx_outline', 'read']) {
    expect(classify(tool, { path: '/lab/a.md' })).toStrictEqual({ kind: 'file', path: 'a.md' })
    expect(classify(tool, { path: '/other/a.md' })).toStrictEqual({ kind: 'file', path: '/other/a.md' })
  }
  expect(classify('read', { path: 'a.md' })).toStrictEqual({ kind: 'file', path: 'notes/a.md' })
  expect(classify('external_tools_call', {}, { externalTool }, '{"id":"letter","body":"secret"}')).toStrictEqual({
    kind: 'tool',
    server: 'Orbit',
    action: 'get_message',
    resultId: 'letter',
  })
  expect(classify('external_tools_call', {}, { externalTool: { ...externalTool, group: 'changes' } })).toBeUndefined()
  expect(classify('bash', { command: 'cooperate search Moon' })).toStrictEqual({ kind: 'search', query: 'Moon', results: [] })
  expect(classify('read_panel_messages', { panelId: 'p' })).toStrictEqual({ kind: 'workspace', panel: 'p' })
  expect(classify('workspace_search', {}, { hits: [{ kind: 'file', path: 'test.md', snippet: 'secret' }] })).toStrictEqual({
    kind: 'workspace',
    items: [{ kind: 'file', id: 'test.md' }],
  })
  expect(classify('map_read', { map: 'm' })).toMatchObject({ kind: 'workspace', items: [{ kind: 'map', id: 'm' }] })
  expect(classify('board_read', { card: 'c' })).toStrictEqual({ kind: 'workspace', items: [{ kind: 'card', id: 'c' }] })
  for (const tool of ['bash', 'terminal_read', 'edit']) expect(classify(tool, { command: 'cat a' })).toBeUndefined()
})
function fixture(agent = 'cate-agent:ws:cate-direct:orbit', privateChat = false) {
  const entries: unknown[] = []
  const records: ReadRecord[] = []
  const append = vi.fn(async (record: ReadRecord) => {
    records.push(record)
  })
  const report = vi.fn()
  const recorder = new ProvenanceRecorder({
    root: '/lab',
    cwd: '/lab',
    agent,
    model: 'faux',
    chat: 'orbit',
    transcript: 'orbit.jsonl',
    privateChat: async () => privateChat,
    tail: async (enough) => {
      entries
        .slice()
        .reverse()
        .some((entry) => enough(JSON.stringify(entry)))
      return ''
    },
    append,
    report,
  })
  const user = (id: string) => entries.push({ id, type: 'message', message: { role: 'user', content: 'bodysecret' } })
  user('u1')
  function read(tool: string, args: object, details: object = {}, isError = false, text = '{"id":"letter","body":"bodysecret"}') {
    const id = 'call' + entries.length
    entries.push({
      type: 'message',
      id: 'a' + id,
      message: { role: 'assistant', model: 'faux', content: [{ type: 'toolCall', id, name: tool, arguments: args }] },
    })
    const message = {
      role: 'toolResult',
      toolName: tool,
      toolCallId: id,
      details,
      isError,
      content: [{ type: 'text', text }],
    }
    entries.push({ type: 'message', id: 'e' + id, message })
    recorder.observe({ type: 'tool_execution_start', toolName: tool, toolCallId: id, args })
    recorder.observe({ type: 'tool_execution_end', toolCallId: id, toolName: tool, isError, result: message })
    recorder.observe({ type: 'message_end', message })
    return message
  }
  return { read, user, records, append, report }
}
afterEach(() => {
  vi.useRealTimers()
})
test('T-U-25.1.15 T-I-25.1.33 captures a scripted turn without copied bodies', async () => {
  const f = fixture()
  f.read('browser_read', {}, page)
  f.read('read', { path: '/lab/x' })
  f.read('external_tools_call', {}, { externalTool })
  f.user('u2')
  f.read('bash', { command: 'cooperate search Moon' }, {}, false,
    JSON.stringify({ results: [{ title: 'Moon', url: page.url, snippet: 'bodysecret' }] }))
  f.read('board_read', { card: 'c' })
  await vi.waitFor(() => expect(f.records).toHaveLength(5))
  expect(f.records.map((r) => r.source)).toStrictEqual([
    { kind: 'web', url: page.url, title: 'Orbit' },
    { kind: 'file', path: 'x' },
    { kind: 'tool', server: 'Orbit', action: 'get_message', resultId: 'letter' },
    { kind: 'search', query: 'Moon', results: [{ title: 'Moon', url: page.url }] },
    { kind: 'workspace', items: [{ kind: 'card', id: 'c' }] },
  ])
  f.records.forEach((record, i) => {
    const call = 'call' + [1, 3, 5, 8, 10][i]
    expect(record).toMatchObject({
      v: 1,
      id: expect.any(String),
      at: expect.any(String),
      type: 'used',
      agent: 'cate-agent:ws:cate-direct:orbit',
      activity: {
        turn: i < 3 ? 'u1' : 'u2',
        tool: expect.any(String),
        toolCallId: call,
        entryId: 'e' + call,
        model: 'faux',
      },
      chat: { id: 'orbit', link: 'cooperate:chat/orbit/e' + call, private: false, transcript: 'orbit.jsonl' },
    })
    expect(JSON.stringify(record)).not.toContain('bodysecret')
  })
})
test('T-I-25.1.34 T-I-25.1.35 skips failed, blocked, refused and unnamed reads', async () => {
  const f = fixture()
  f.read('browser_read', {}, page, true)
  f.read('browser_search', {}, { empty: true, reason: 'bot-challenge' })
  f.read('external_tools_call', {}, { externalTool: { ...externalTool, outcome: 'refused' } })
  f.read('browser_read', {})
  f.read('read', {})
  await vi.waitFor(() => expect(f.report).toHaveBeenCalledTimes(2))
  expect(f.report.mock.calls.map(([event]) => event.reason)).toStrictEqual(['no-address', 'no-path'])
  expect(f.records).toStrictEqual([])
})
test.each(['worker:orbit', 'cate-agent:ws:cate-direct:quick', 'voice:orbit'])(
  'T-I-25.1.36 T-I-25.1.37 preserves actor %s and privacy',
  async (agent) => {
    const f = fixture(agent, true)
    f.read('read', { path: 'x' })
    await vi.waitFor(() => expect(f.records).toMatchObject([{ agent, chat: { private: true } }]))
  },
)
test('T-U-25.1.16 T-I-25.1.40 schedules after handoff and reports failures and missed count', async () => {
  vi.useFakeTimers()
  const f = fixture()
  let reject!: (error: Error) => void
  f.append.mockReturnValueOnce(
    new Promise<void>((_, fail) => {
        reject = fail
      }),
  )
  const result = f.read('browser_read', {}, page)
  expect(f.append).not.toHaveBeenCalled()
  await vi.runAllTimersAsync()
  expect(result.details).toStrictEqual(page)
  reject(new Error('disk full'))
  await vi.runAllTimersAsync()
  f.read('read', { path: 'x' })
  await vi.runAllTimersAsync()
  expect(f.report.mock.calls.map(([event]) => event.kind)).toStrictEqual(['provenance.record.fail', 'provenance.record'])
  expect(f.report.mock.calls[1][0].missed).toBe(1)
})

test.each([
  ['workspace_search', { hits: [] }],
  ['board_read', {}],
  ['read_panel_messages', {}],
  ['workspace_search', { hits: [{ path: '' }] }],
  ['map_search', { map: { id: 'm' }, nodes: [] }],
] as const)('T-I-25.1.35 %s without a source (%j) writes neither a record nor an event', async (tool, details) => {
  vi.useFakeTimers()
  const f = fixture()
  f.read(tool, { map: 'm' }, details)
  await vi.runAllTimersAsync()
  expect(f.append).not.toHaveBeenCalled()
  expect(f.report).not.toHaveBeenCalled()
})

test('T-U-25.1.14 lists each search item once by kind and id', () => {
  const chat = { chat: { id: 'x' } }
  expect(classify('workspace_search', {}, { hits: [chat, { path: 'x' }, chat] })).toStrictEqual({
    kind: 'workspace', items: [{ kind: 'chat', id: 'x' }, { kind: 'file', id: 'x' }],
  })
})
test('T-U-25.1.14 lists a repeated map node only once', () => {
  expect(classify('map_search', { map: 'm' }, { nodes: [{ id: 'n' }, { id: 'n' }] })).toStrictEqual({
    kind: 'workspace', items: [{ kind: 'map', id: 'm' }, { kind: 'node', id: 'n' }],
  })
})
