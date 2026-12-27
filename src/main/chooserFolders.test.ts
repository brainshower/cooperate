// The New workspace step's folder asks — Phase 23.4 (Remote Works Like Local REQ-028 AC3, AC4, AC6; INV-05)
// Test Plans: remote-works-like-local §4.5.8, open-existing-workspace §1
import { describe, expect, it, test, vi } from 'vitest'

// These IPC and credential boundaries are unused by the pre-join request handler.
vi.mock(import('electron'), () => ({}))
vi.mock(import('./logger'), () => ({}))
vi.mock(import('./runtime/sshSecretStore'), () => ({}))
vi.mock(import('./ipc/connectionSteps'), () => ({}))

import { answerFolderAsk, asFolderAsk, folderRefusal } from './chooserFolders'
import { ServerSessionError, type ServerSession } from './serve/serverSession'

function session(overrides: Partial<ServerSession> = {}, folders = true): ServerSession {
  return {
    supports: () => folders,
    home: vi.fn<ServerSession['home']>(async () => '/home/sam'),
    folders: vi.fn<ServerSession['folders']>(async () => ({ folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: true }], truncated: false })),
    checkFolder: vi.fn<ServerSession['checkFolder']>(async () => ({ hasWorkspace: false })),
    makeFolder: vi.fn<ServerSession['makeFolder']>(async (parent: string, name: string) => `${parent}/${name}`),
    makeWorkspace: vi.fn<ServerSession['makeWorkspace']>(async () => ({ made: true })),
    ...overrides,
  } as unknown as ServerSession
}

// Covers: T-I-23.4.24
// Requirement: REQ-028: When browsing server folders, the chooser shall handle supported folder requests and report invalid, failed or unsupported requests.
describe('a server\'s folders asked before joining', () => {
  it('home, list, New Folder and making the workspace come back as answers', async () => {
    await expect(answerFolderAsk(session(), { op: 'home' })).resolves.toStrictEqual({ ok: true, home: '/home/sam' })
    await expect(answerFolderAsk(session(), { op: 'list', folder: '/home/sam' })).resolves.toStrictEqual({ ok: true, folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: true }] })
    await expect(answerFolderAsk(session(), { op: 'make-folder', parent: '/home/sam', name: 'newsletter' })).resolves.toStrictEqual({ ok: true, path: '/home/sam/newsletter' })
    await expect(answerFolderAsk(session(), { op: 'make-workspace', folder: '/home/sam/site' })).resolves.toStrictEqual({ ok: true, made: true })
  })

  it('the server\'s refusal is said as its reason, not as "can\'t reach"; a dropped connection is "can\'t reach"', async () => {
    const refusing = session({ makeFolder: vi.fn<ServerSession['makeFolder']>(async () => { throw new ServerSessionError('exists') }) })
    await expect(answerFolderAsk(refusing, { op: 'make-folder', parent: '/home/sam', name: 'site' })).resolves.toStrictEqual({ ok: false, reason: 'exists' })
    const dropped = session({ folders: vi.fn<ServerSession['folders']>(async () => { throw new ServerSessionError('closed') }) })
    await expect(answerFolderAsk(dropped, { op: 'list', folder: '/home/sam' })).resolves.toStrictEqual({ ok: false, reason: 'unreachable' })
    expect(folderRefusal(new Error('anything'))).toBe('unreachable')
    expect(folderRefusal(new ServerSessionError('cant-open'))).toBe('cant-open')
  })

  it('an older server without folders is said plainly, and asked nothing (INV-05)', async () => {
    const older = session({}, false)
    await expect(answerFolderAsk(older, { op: 'home' })).resolves.toStrictEqual({ ok: false, reason: 'older' })
    expect(older.home).not.toHaveBeenCalled()
  })

  it('only well-formed asks with absolute folders get through', () => {
    expect(asFolderAsk({ op: 'list', folder: '/srv' })).toStrictEqual({ op: 'list', folder: '/srv' })
    expect(asFolderAsk({ op: 'list', folder: 'srv' })).toBeNull()
    expect(asFolderAsk({ op: 'make-folder', parent: '/srv', name: 'x' })).toStrictEqual({ op: 'make-folder', parent: '/srv', name: 'x' })
    expect(asFolderAsk({ op: 'make-folder', parent: '/srv' })).toBeNull()
    expect(asFolderAsk({ op: 'remove', folder: '/srv' })).toBeNull()
    expect(asFolderAsk(null)).toBeNull()
  })
})

// Requirement: REQ-005: When safe folder verification is unavailable, the chooser shall reject both legacy results and accept verified absence only from capable servers.
test('T-I-23.4.98 only servers supporting verified folder checks can authorize opening or creation', async () => {
  const legacy = session({
    supports: feature => feature === 'folders',
    checkFolder: async folder => ({ hasWorkspace: folder === '/saved' }),
  })
  await expect(answerFolderAsk(legacy, { op: 'check', folder: '/saved' })).resolves.toStrictEqual({ ok: false, reason: 'older' })
  await expect(answerFolderAsk(legacy, { op: 'check', folder: '/other' })).resolves.toStrictEqual({ ok: false, reason: 'older' })
  await expect(answerFolderAsk(session(), { op: 'check', folder: '/other' })).resolves.toStrictEqual({ ok: true, hasWorkspace: false })
})
