// Test Plan: provenance-foundations §4.2.4, provenance-foundations §4.3.2, provenance-foundations §4.4.2
import { expect, vi, test } from 'vitest'
import { recordChatReport, readEvent } from './provenanceEvents'
import { journalReport } from './journalReport'

const state = vi.hoisted(() => ({ active: true, write: vi.fn(), list: vi.fn() }))
vi.mock('./captureRuntime', () => ({ optimizationCaptureActive: () => state.active, recordJournalEvent: state.write }))
vi.mock('../workspaceFileRuntime', () => ({
  workspaceFileRuntime: () => ({ path: '/orbit', runtime: { file: { provenance: state.list } } }),
}))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: '/orbit' }) }))

test('T-I-25.1.20 counts retained records across the deleted family', async () => {
  state.list.mockResolvedValue(['c', 'other', 'w', 'c'].map((id) => ({ chat: { id } })))
  await recordChatReport('ws', { kind: 'delete', ids: ['c', 'w'] })
  expect(state.write).toHaveBeenCalledWith({ ws: 'ws', kind: 'chat.delete', data: { workers: 1, records: 3 } })
})
test('T-I-25.1.24 admits only known reasons and emits nothing while off', async () => {
  state.write.mockClear()
  for (const reason of ['chat-deleted', 'entry-missing'] as const) {
    const report = { kind: 'missing' as const, reason }
    expect(journalReport({ at: 1, kind: 'chat', workspaceId: 'ws', report })).toMatchObject({ report })
    await recordChatReport('ws', report)
    expect(state.write).toHaveBeenCalledWith({ ws: 'ws', kind: 'chat.link.missing', data: { reason } })
  }
  expect(
    journalReport({ at: 1, kind: 'chat', workspaceId: 'ws', report: { kind: 'missing', reason: 'secret' } }),
  ).toBeUndefined()
  state.active = false
  await recordChatReport('ws', { kind: 'missing', reason: 'chat-deleted' })
  expect(state.write).toHaveBeenCalledTimes(2)
  state.active = true
})
test('T-I-25.1.35 T-I-25.1.40 names missing sources and reports only safe failure fields', () => {
  expect(
    readEvent({ kind: 'provenance.read.unnamed', tool: 'browser_read', reason: 'no-address' }, 'session'),
  ).toMatchObject({
    kind: 'provenance.read.unnamed',
    data: { reason: 'no-address', tool: 'browser_read' },
  })
  const error = Object.assign(new Error('https://orbit.test/bodysecret'), { code: 'ENOSPC' })
  const event = readEvent({ kind: 'provenance.record.fail', tool: 'read', error }, 'session')
  expect(event).toMatchObject({ kind: 'provenance.record.fail', data: { tool: 'read', error: { code: 'enospc' } } })
  expect(JSON.stringify(event)).not.toContain('orbit.test')
})
