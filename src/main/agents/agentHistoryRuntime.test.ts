// agentHistoryRuntime — where an agent's history is saved: a file named by the digest of its actor ID, holding the ID
// NO-TRACE: Public Repository Plan decisions 1 and 12 set this name; the renames project has no Test Plan cases.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { idDigest } from '../idDigest'

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-history-runtime-'))
vi.mock(import('electron'), () => ({ app: { getPath: () => userData } }) as never)
vi.mock(import('../actorStore'), () => ({ actorStore: { getActor: (id: string) => ({ id, workspaceId: 'ws-1' }) } }) as never)
vi.mock(import('../logger'), () => ({ default: { info() {}, warn() {}, error() {} } }) as never)

const { agentHistory, flushAgentHistory } = await import('./agentHistoryRuntime')
const folder = path.join(userData, 'agent-overview', 'ws-1')
const READ = { at: '2026-12-21T10:00:00.000Z', names: [] } as never

test('saves an agent\'s history in a file named by the digest of its whole actor ID, with the ID inside', () => {
  const id = 'cate-agent:ws-1:cate-direct:3f9c'
  agentHistory.skillsRead(id, READ)
  flushAgentHistory()
  const file = path.join(folder, `${idDigest(id)}.json`)
  expect(fs.readdirSync(folder)).toContain(`${idDigest(id)}.json`)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ actorId: id, skillsRead: READ })
})

test('reads a history saved without the ID inside (as the one-time migration leaves it), and adds the ID on its next save', () => {
  const id = 'cate-agent:ws-1:cate-direct:7a01'
  const file = path.join(folder, `${idDigest(id)}.json`)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ resources: [], files: [{ path: '/work/a.md', marker: 'read', writeDeleted: false, history: [] }] }))
  expect(agentHistory.get(id).files.map(entry => entry.path)).toStrictEqual(['/work/a.md'])
  agentHistory.skillsRead(id, READ)
  flushAgentHistory()
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ actorId: id, files: [{ path: '/work/a.md' }] })
})
