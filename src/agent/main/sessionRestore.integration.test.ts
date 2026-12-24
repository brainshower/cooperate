import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import type { Runtime } from '../../main/runtime/types'
import { withFileAccess } from '../../main/runtime/withFileAccess'
import { addAllowedRoot, removeAllowedRoot } from '../../main/ipc/pathValidation'
import { buildDaemonRuntime } from '../../runtime/capabilities'

const fixture = vi.hoisted(() => ({ userData: '', runtime: undefined as Runtime | undefined }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.userData } }))
vi.mock('../../main/runtime/runtimeManager', () => ({ runtimes: { resolve: () => fixture.runtime } }))
import { prepareCodingDir, hostSessionsDir } from './codingDir'
import { appendChatEvent, readChatEvents, updateChatEvent } from './chatEvents'
import { deleteSession, listSessions, loadSessionTranscript, readSessionFile } from './sessionFiles'
import type { ChatEvent } from '../../shared/chatEvents'

const access = { scopeId: 'restored-workspace', ownerWindowId: 41 }
let root: string
let daemon: ReturnType<typeof buildDaemonRuntime>
let file: string
beforeEach(async () => {
  // Outside tmp (which has special allowances), and outside the runtime's own scope.
  root = await fs.realpath(await fs.mkdtemp(path.join(os.homedir(), '.restore-test-')))
  fixture.userData = path.join(root, 'userdata')
  await fs.mkdir(fixture.userData)
  daemon = buildDaemonRuntime({ id: 'local' })
  fixture.runtime = daemon.runtime
  addAllowedRoot(root, access.scopeId)
  file = path.join(hostSessionsDir('local', root), 'saved.jsonl')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, [
    { type: 'session', id: 'saved', cwd: root, timestamp: '2026-10-25T10:00:00Z' },
    { type: 'message', id: 'u', timestamp: '2026-10-25T10:00:01Z', message: { role: 'user', content: 'Remember this conversation' } },
    { type: 'message', id: 'a', timestamp: '2026-10-25T10:00:02Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Saved answer' }] } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
})
afterEach(async () => {
  daemon.killAll()
  removeAllowedRoot(root, access.scopeId)
  await fs.rm(root, { recursive: true, force: true })
})

test('restores history, prepares startup, and retains access for auth and sleep checks after reconnect', async () => {
  const native = await fs.readFile(file, 'utf8')
  await expect(prepareCodingDir(daemon.runtime, root)).rejects.toThrow(/Access denied/)
  await expect(loadSessionTranscript(file, { scopeId: 'local' })).rejects.toThrow(/Access denied/)
  const scoped = withFileAccess(daemon.runtime, access)
  await prepareCodingDir(scoped, root)
  expect((await listSessions(root, access))[0].id).toBe('saved')
  await expect(loadSessionTranscript(file, access)).resolves.toMatchObject([{ type: 'user' }, { type: 'assistant', text: 'Saved answer' }])
  const event: ChatEvent = { kind: 'goal', actorId: 'agent', at: '2026-10-25T10:00:03Z', from: null, to: 'Continue', by: { kind: 'human', name: 'You' } }
  const row = await appendChatEvent(file, event, access)
  await updateChatEvent(file, { ...row, event: { ...event, to: 'Continue the same chat' } }, access)
  await expect(readChatEvents(file, access)).resolves.toContain('Continue the same chat')
  // These are the same scoped file operations PiRpcClient retains for sleep/wake.
  await expect(scoped.file.stat(file)).resolves.toMatchObject({ isFile: true })
  await expect(scoped.file.readFile(file)).resolves.toBe(native)

  // Simulate loss of daemon root state and the acknowledged registration on reconnect.
  daemon.killAll()
  removeAllowedRoot(root, access.scopeId)
  daemon = buildDaemonRuntime({ id: 'local' }); fixture.runtime = daemon.runtime
  await expect(loadSessionTranscript(file, access)).rejects.toThrow(/Access denied/)
  await daemon.runtime.addAllowedRoot(root, access.scopeId)
  await expect(loadSessionTranscript(file, access)).resolves.toHaveLength(3)
  await expect(readSessionFile(file, access)).resolves.toBe(native)
  await expect(fs.readFile(file, 'utf8')).resolves.toBe(native)
})

test('rejects missing and foreign scopes for history, events, and deletion', async () => {
  for (const context of [{ scopeId: 'foreign-workspace' }, undefined]) {
    await expect(readSessionFile(file, context!)).rejects.toThrow(/Access denied|context is required/)
    await expect(readChatEvents(file, context!)).rejects.toThrow(/Access denied|context is required/)
    await expect(deleteSession(file, context!)).rejects.toThrow(/Access denied|context is required/)
  }
  await expect(fs.readFile(file, 'utf8')).resolves.toContain('Saved answer')
})

test('distinguishes an absent optional sidecar from a genuinely missing conversation', async () => {
  await expect(readChatEvents(file, access)).resolves.toBe('')
  await expect(loadSessionTranscript(file, access)).resolves.toHaveLength(2)
  await fs.unlink(file)
  await expect(loadSessionTranscript(file, access)).rejects.toThrow(/ENOENT/)
})

test('discards a stale workspace credential copy without importing it over global credentials', async () => {
  const { sharedAuthPath, hostCodingDir } = await import('./codingDir')
  const shared = sharedAuthPath()
  const legacy = path.join(hostCodingDir('local', root), 'auth.json')
  await fs.mkdir(path.dirname(shared), { recursive: true })
  await fs.writeFile(shared, '{"anthropic":{"type":"oauth","refresh":"current"}}')
  await fs.writeFile(legacy, '{"anthropic":{"type":"oauth","refresh":"obsolete"}}')
  await prepareCodingDir(withFileAccess(daemon.runtime, access), root)
  await expect(fs.stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.readFile(shared, 'utf8')).resolves.toContain('current')
})
