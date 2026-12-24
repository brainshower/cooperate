// The New workspace step's folder asks — Phase 23.4 (Remote Works Like Local REQ-028 AC3, AC4, AC6; INV-05)
// Test Plan: remote-works-like-local §4.5.8
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
vi.mock('./runtime/sshSecretStore', () => ({ serverRecordById: vi.fn() }))
vi.mock('./ipc/connectionSteps', () => ({ askServer: vi.fn() }))

import { answerFolderAsk, asFolderAsk, folderRefusal } from './chooserFolders'
import { ServerSessionError, type ServerSession } from './serve/serverSession'

function session(overrides: Partial<ServerSession> = {}, folders = true): ServerSession {
  return {
    supports: () => folders,
    home: vi.fn(async () => '/home/sam'),
    folders: vi.fn(async () => ({ folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: true }], truncated: false })),
    checkFolder: vi.fn(async () => ({ hasWorkspace: false })),
    makeFolder: vi.fn(async (parent: string, name: string) => `${parent}/${name}`),
    makeWorkspace: vi.fn(async () => ({ made: true })),
    ...overrides,
  } as unknown as ServerSession
}

describe('T-I-23.4.24 a server\'s folders asked before joining', () => {
  it('home, list, New Folder and making the workspace come back as answers', async () => {
    await expect(answerFolderAsk(session(), { op: 'home' })).resolves.toStrictEqual({ ok: true, home: '/home/sam' })
    await expect(answerFolderAsk(session(), { op: 'list', folder: '/home/sam' })).resolves.toStrictEqual({ ok: true, folders: [{ name: 'site', path: '/home/sam/site', hasWorkspace: true }] })
    await expect(answerFolderAsk(session(), { op: 'make-folder', parent: '/home/sam', name: 'newsletter' })).resolves.toStrictEqual({ ok: true, path: '/home/sam/newsletter' })
    await expect(answerFolderAsk(session(), { op: 'make-workspace', folder: '/home/sam/site' })).resolves.toStrictEqual({ ok: true, made: true })
  })

  it('the server\'s refusal is said as its reason, not as "can\'t reach"; a dropped connection is "can\'t reach"', async () => {
    const refusing = session({ makeFolder: vi.fn(async () => { throw new ServerSessionError('exists') }) })
    await expect(answerFolderAsk(refusing, { op: 'make-folder', parent: '/home/sam', name: 'site' })).resolves.toStrictEqual({ ok: false, reason: 'exists' })
    const dropped = session({ folders: vi.fn(async () => { throw new ServerSessionError('closed') }) })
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
