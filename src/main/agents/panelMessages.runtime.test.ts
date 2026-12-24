import { beforeEach, expect, vi, test } from 'vitest'
import { getPanelMessages } from './panelMessages'
const h = vi.hoisted(() => ({
  root: 'cooperate-runtime://ssh-test/work',
  sessionFile: '/work/.cooperate/agent/sessions/chat.jsonl',
  readFile: vi.fn(async () => '{"type":"session","id":"remote"}\n{"type":"message","id":"one","message":{"role":"user","content":"Remote human question"}}\n'),
  resolve: vi.fn(),
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { panelConversationSessions: () => [] } }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: h.root }) }))
vi.mock('../projectChatsStore', () => ({ loadChats: async () => [{ id: 'chat', title: 'Remote', hostPanelId: 'panel', sessionFile: h.sessionFile }] }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: h.resolve } }))
beforeEach(() => {
  h.root = 'cooperate-runtime://ssh-test/work'
  h.sessionFile = '/work/.cooperate/agent/sessions/chat.jsonl'
  h.resolve.mockReset().mockImplementation(id => {
    if (id !== 'ssh-test') throw new Error('Wrong runtime')
    return { file: { readFile: h.readFile } }
  })
  h.readFile.mockClear()
})
test('reads retained remote transcripts using the workspace runtime when saved RPC paths are unqualified', async () => {
  await expect(getPanelMessages('ws', 'panel', {})).resolves.toMatchObject({ source: 'transcript', state: 'inactive', messages: [{ text: 'Remote human question' }] })
  expect(h.resolve).toHaveBeenCalledWith('ssh-test')
  expect(h.readFile).toHaveBeenCalledWith('/work/.cooperate/agent/sessions/chat.jsonl', { scopeId: 'ws' })
})
test('preserves an already qualified remote transcript locator', async () => {
  h.sessionFile = 'cooperate-runtime://ssh-test/work/.cooperate/agent/sessions/chat.jsonl'
  expect((await getPanelMessages('ws', 'panel', {})).messages[0].text).toBe('Remote human question')
})
test('does not read an arbitrary file as a Pi transcript', async () => {
  h.sessionFile = '/work/private.json'
  await expect(getPanelMessages('ws', 'panel', {})).rejects.toMatchObject({ code: 'transcript-unavailable' })
  expect(h.readFile).not.toHaveBeenCalled()
})
