// Test Plan: cooperate-rename §4.1.2
import { afterEach, describe, expect, it, vi, test } from 'vitest'
import { normalizeWorkspaceConfig, resolveWorkspaceConfig, worktreeLinkError } from './workspaceConfig'
import { FILE_EXCLUSIONS } from './types'
import { BRAND } from './brand'
import { swappedBrandModule, SWAPPED_PINNED } from '../test/brandSwap'

describe('workspace configuration', () => {
  it('fills defaults without migrating global settings', () => {
    const config = resolveWorkspaceConfig(normalizeWorkspaceConfig({ version: 1, fileExclusions: [], voiceTurnLog: false }))
    expect(config.files.excluded).toStrictEqual(FILE_EXCLUSIONS)
    expect(config.voice.keepLog).toBe(true)
    expect(config.appearance).toStrictEqual({ gridStyle: 'lines', backgroundImage: '', backgroundImageOpacity: 0.4 })
  })
  it('drops unknown fields, permissions and invalid values', () => {
    expect(normalizeWorkspaceConfig({ version: 1, cliEnabled: true, appearance: { gridStyle: 'bad', backgroundImageOpacity: 2 }, terminalAgents: { status: { codex: 'off', unknown: 'on' }, cliEnabled: true } })).toStrictEqual({ version: 1, appearance: {}, terminalAgents: { status: { codex: 'off' } } })
  })
  it('keeps explicitly empty exclusions and filters unsafe link entries', () => {
    const config = resolveWorkspaceConfig({ version: 1, files: { excluded: [] }, worktrees: { links: ['node_modules/', '../secret', '/tmp', `${BRAND.pinned.projectDirName}/secret`] } })
    expect(config.files.excluded).toStrictEqual([])
    expect(config.worktrees.links).toStrictEqual(['node_modules'])
  })
  it.each(['/tmp', '~/.ssh', 'C:\\temp', '../a', 'a/../b', '.git', `${BRAND.pinned.projectDirName}/keys`])('rejects unsafe worktree link %s', value => {
    expect(worktreeLinkError(value)).not.toBeNull()
  })
})

test.each([undefined, 0, 2, '1'])('phase17 T-U-021 rejects unsupported config version %s for quarantine', version => {
  expect(() => normalizeWorkspaceConfig({ version, appearance: { gridStyle: 'dots' } })).toThrow('Unsupported workspace configuration version')
})

test('phase17 T-U-022 drops credential and permission fields on read and after a write round trip', () => {
  const credentialKeys = ['apiKey', 'token', 'cliEnabled', 'permissions']
  const planted = Object.fromEntries(
    credentialKeys.map(key => [key, key === 'permissions' ? { cliEnabled: true } : 'secret']),
  )
  const fromRepo = {
    version: 1,
    ...planted,
    appearance: { gridStyle: 'dots', ...planted },
    voice: { keepLog: false, ...planted },
    terminalAgents: { status: { codex: 'on' }, ...planted },
    worktrees: { links: ['node_modules'], ...planted },
    files: { excluded: ['dist'], ...planted },
    skills: { folders: ['skills'], ...planted },
  }
  const read = normalizeWorkspaceConfig(fromRepo)
  // The store writes exactly the normalized object; read it back as the next launch would.
  const written = JSON.stringify(read)
  const reread = normalizeWorkspaceConfig(JSON.parse(written))
  for (const key of credentialKeys) {
    expect(written).not.toContain(`"${key}"`)
    expect(JSON.stringify(resolveWorkspaceConfig(reread))).not.toContain(`"${key}"`)
  }
  expect(written).not.toContain('secret')
  expect(reread).toStrictEqual(read)
  expect(reread).toMatchObject({
    appearance: { gridStyle: 'dots' }, voice: { keepLog: false },
    terminalAgents: { status: { codex: 'on' } }, worktrees: { links: ['node_modules'] },
  })
})

test('phase17 T-U-021 drops bad values, including an unknown agent mode, and fills every default', () => {
  const normalized = normalizeWorkspaceConfig({
    version: 1,
    extra: true,
    appearance: { gridStyle: 'hex', backgroundImage: 7, backgroundImageOpacity: -0.1, extra: 1 },
    voice: { keepLog: 'yes' },
    terminalAgents: { status: { codex: 'sometimes', 'claude-code': 'on' }, teachCateCommand: 'no' },
    worktrees: { links: 'node_modules' },
    files: { excluded: 'dist' },
  })
  expect(normalized).toStrictEqual({
    version: 1,
    appearance: {},
    terminalAgents: { status: { 'claude-code': 'on' } },
    worktrees: {},
    files: {},
  })
  expect(resolveWorkspaceConfig({ version: 1 })).toStrictEqual({
    version: 1,
    externalTools: { off: [] },
    appearance: { gridStyle: 'lines', backgroundImage: '', backgroundImageOpacity: 0.4 },
    skills: { folders: [], off: [], globalOff: [], catalog: [], availableTo: {} },
    files: { excluded: FILE_EXCLUSIONS },
    voice: { keepLog: true },
    chats: { agentSearch: true },
    terminalAgents: { status: {}, teachCateCommand: true },
    worktrees: { links: [] },
  })
})

test('T-U-016 chats.agentSearch defaults to on, keeps a saved off, and ignores a value that is not true or false', () => {
  expect(resolveWorkspaceConfig({ version: 1 }).chats).toStrictEqual({ agentSearch: true })
  expect(resolveWorkspaceConfig({ version: 1, chats: { agentSearch: false } }).chats).toStrictEqual({ agentSearch: false })
  expect(normalizeWorkspaceConfig({ version: 1, chats: { agentSearch: 'no' } }).chats).toBeUndefined()
  expect(resolveWorkspaceConfig({ version: 1, chats: { agentSearch: 'no' } } as never).chats).toStrictEqual({ agentSearch: true })
  expect(normalizeWorkspaceConfig({ version: 1, chats: { agentSearch: false, extra: 1 } })).toStrictEqual({ version: 1, chats: { agentSearch: false } })
})

test.each([
  ['inside the workspace, relative', 'images/bg.png', 'skills'],
  ['outside the workspace, absolute', '/Users/me/Pictures/gone.png', '/Users/me/shared-skills'],
])('phase17 T-U-021 keeps a path %s exactly as saved, even when it no longer exists', (
  _where,
  image,
  folder,
) => {
  // The store keeps each saved path as written; drawing falls back to the default grid
  // for a missing image (T-I-080) while the saved value stays.
  const saved = { version: 1, appearance: { backgroundImage: image }, skills: { folders: [folder] } }
  const resolved = resolveWorkspaceConfig(normalizeWorkspaceConfig(JSON.parse(JSON.stringify(saved))))
  expect(resolved.appearance.backgroundImage).toBe(image)
  expect(resolved.skills.folders).toStrictEqual([folder])
})

describe('T-U-20.1.04 reserved worktree-link folder from the brand registry', () => {
  afterEach(() => { vi.doUnmock('./brand'); vi.resetModules() })
  async function swapped() {
    vi.resetModules()
    vi.doMock(import('./brand'), () => swappedBrandModule())
    return import('./workspaceConfig')
  }
  it('T-U-20.1.04 rejects a link inside the configured project folder, in any case', async () => {
    const { worktreeLinkError: check } = await swapped()
    expect(check(`${SWAPPED_PINNED.projectDirName}/keys`)).toBe('reserved')
    expect(check(SWAPPED_PINNED.projectDirName.toUpperCase())).toBe('reserved')
    expect(check('.git/hooks')).toBe('reserved')
  })
  it('T-U-20.1.04 accepts a .cooperate folder once the project folder has another name', async () => {
    const { worktreeLinkError: check } = await swapped()
    expect(check('.cooperate/keys')).toBeNull()
    expect(check(`${SWAPPED_PINNED.projectDirName}x/keys`)).toBeNull()
  })
})
