import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import {
  SKILLS_SET_TOKEN,
  SKILLS_SCOPE_CHANGE,
  SKILLS_SCOPE_CATALOG,
  SKILLS_SCOPE_FILE,
} from '../../shared/ipc-channels'
const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  change: vi.fn(),
  catalog: vi.fn(),
  checked: vi.fn(),
  readFile: vi.fn(),
  reveal: vi.fn(),
  sync: vi.fn(),
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      state.handlers.set(name, handler),
  },
  shell: { showItemInFolder: state.reveal },
}))
vi.mock('../../main/windowRegistry', () => ({
  windowFromEvent: () => ({ id: 9 }), broadcastToAll: vi.fn(),
}))
vi.mock('../../main/runtime/runtimeManager', () => ({
  runtimes: { resolve: () => ({}) },
}))
vi.mock('../../main/worktreeContext', () => ({
  listWorktreeCheckouts: async () => ['/repo/tree'],
}))
vi.mock('./skillsMirror', () => ({ syncWorkspaceSkills: state.sync }))
vi.mock('./seedWorkspaceCliSkill', () => ({ reinstallCateCliSkill: vi.fn() }))
vi.mock('./skillsService', () => ({
  readSkillsSnapshot: vi.fn(),
  rescanSkills: vi.fn(),
  mutateSkills: state.change,
  catalogSkill: state.catalog,
  checkedSkill: state.checked,
  readCheckedFile: state.readFile,
  serializeSkills: (_s: unknown, fn: () => unknown) => fn(),
}))
vi.mock('./skillsRegistry', () => ({
  getMergedIndex: vi.fn(),
  refresh: vi.fn(),
  getPreview: vi.fn(),
}))
vi.mock('./skillSources', () => ({
  listSources: vi.fn(),
  addSource: vi.fn(),
  removeSource: vi.fn(),
  getToken: vi.fn(),
  setToken: vi.fn(),
}))
vi.mock('./skillsConfig',()=>({initializeSkillsConfig:vi.fn()}))
import { registerSkillHandlers } from './ipcSkills'
const scope = { scope: 'workspace', cwd: '/repo', workspaceId: 'ws' }
beforeEach(() => {
  vi.clearAllMocks()
  state.handlers.clear()
  state.change.mockResolvedValue({ config: {}, result: null })
  state.catalog.mockResolvedValue({ config: {}, result: null })
  state.checked.mockResolvedValue({ filePath: '/repo/skill/SKILL.md' })
  state.readFile.mockResolvedValue({
    content: 'body',
    locator: '/repo/skill/SKILL.md',
  })
  state.sync.mockResolvedValue({ warnings: [] })
  registerSkillHandlers()
})
test('T-I-010 routes scoped mutations and reports failure without claiming a save', async () => {
  await expect(
    state.handlers.get(SKILLS_SCOPE_CHANGE)!({}, scope, {
      type: 'switch',
      filePath: 'file',
      enabled: false,
    }),
  ).resolves.toMatchObject({ ok: true })
  state.change.mockRejectedValueOnce(new Error('disk full'))
  await expect(
    state.handlers.get(SKILLS_SCOPE_CHANGE)!({}, scope, {
      type: 'switch',
      filePath: 'file',
      enabled: false,
    }),
  ).resolves.toStrictEqual({ ok: false, error: 'disk full' })
})
test('T-I-018 retains worktree propagation after a scoped catalog add', async () => {
  await state.handlers.get(SKILLS_SCOPE_CATALOG)!({}, scope, { id: 'demo' })
  expect(state.sync).toHaveBeenCalledWith('/repo', '/repo/tree')
})
test('T-I-044 refuses unknown files before revealing or opening', async () => {
  state.checked.mockRejectedValue(new Error('Not checked'))
  for (const action of ['open', 'reveal', 'read'])
    await expect(
      state.handlers.get(SKILLS_SCOPE_FILE)!(
        {},
        scope,
        '/secret',
        action,
      ),
    ).resolves.toStrictEqual({ ok: false, error: 'Not checked' })
  expect(state.reveal).not.toHaveBeenCalled()
  expect(state.readFile).not.toHaveBeenCalled()
})
test('grants checked editor access to the requesting window and omits remote reveal', async () => {
  await state.handlers.get(SKILLS_SCOPE_FILE)!(
    {},
    scope,
    '/repo/skill/SKILL.md',
    'open',
  )
  expect(state.readFile).toHaveBeenCalledWith(scope, '/repo/skill/SKILL.md', 9)
  await expect(
    state.handlers.get(SKILLS_SCOPE_FILE)!(
      {},
      { ...scope, cwd: 'cooperate-runtime://server/repo' },
      '/repo/skill/SKILL.md',
      'reveal',
    ),
  ).resolves.toMatchObject({ ok: false })
})

test('T-I-043 reveals a checked local file through the shell', async () => {
  await expect(
    state.handlers.get(SKILLS_SCOPE_FILE)!(
      {},
      scope,
      '/repo/skill/SKILL.md',
      'reveal',
    ),
  ).resolves.toMatchObject({ ok: true })
  expect(state.reveal).toHaveBeenCalledWith('/repo/skill/SKILL.md')
})
test('registers scoped handlers and reinstall, with no retired handlers', () => {
  expect(state.handlers.has('skills:reinstallCateCli')).toBe(true)
  for (const key of [
    'skills:install',
    'skills:uninstall',
    'skills:listInstalled',
    'skills:reveal',
    'skills:save',
    'skills:unsave',
    'skills:listSaved',
    'skills:discover',
  ])
    expect(state.handlers.has(key)).toBe(false)
})
test('one-shot failures are gated and leave the following operation usable', async () => {
  vi.stubEnv('CATE_E2E', '1')
  try {
    for (const operation of ['change', 'catalog', 'read', 'open', 'reveal']) {
      process.env.CATE_E2E_SKILLS_FAIL_NEXT = operation
      const channel =
        operation === 'change'
          ? SKILLS_SCOPE_CHANGE
          : operation === 'catalog'
            ? SKILLS_SCOPE_CATALOG
            : SKILLS_SCOPE_FILE
      const args =
        operation === 'change'
          ? [{}, scope, { type: 'switch' }]
          : operation === 'catalog'
            ? [{}, scope, { id: 'demo' }]
            : [{}, scope, '/repo/skill/SKILL.md', operation]
      await expect(state.handlers.get(channel)!(...args)).resolves.toMatchObject({
        ok: false,
      })
      await expect(state.handlers.get(channel)!(...args)).resolves.toMatchObject({
        ok: true,
      })
    }
    vi.stubEnv('CATE_E2E', '0')
    process.env.CATE_E2E_SKILLS_FAIL_NEXT = 'reveal'
    await expect(
      state.handlers.get(SKILLS_SCOPE_FILE)!(
        {},
        scope,
        '/repo/skill/SKILL.md',
        'reveal',
      ),
    ).resolves.toMatchObject({ ok: true })
  } finally {
    delete process.env.CATE_E2E_SKILLS_FAIL_NEXT
    vi.unstubAllEnvs()
  }
})

test('sends a refusal of ours as a message key beside its English', async () => {
  const { MessageError } = await import('../../shared/i18n/messageError')
  const { messageText } = await import('../../shared/i18n')
  state.change.mockRejectedValueOnce(new MessageError({ key: 'settings:ai.skills.errors.requiredLocked' }, 'required-locked'))
  const reply = await state.handlers.get(SKILLS_SCOPE_CHANGE)!({}, scope, { type: 'switch', filePath: 'file', enabled: false }) as {
    ok: boolean; error: string; messageRef: { key: 'settings:ai.skills.errors.requiredLocked' }
  }
  expect(reply).toStrictEqual({
    ok: false,
    error: 'Required skills cannot be changed.',
    messageRef: { key: 'settings:ai.skills.errors.requiredLocked' },
  })
  expect(messageText(reply.messageRef)).toBe(reply.error)
})

afterEach(() => vi.unstubAllGlobals())
test.each([200, 401, 403, 429])('phase17 T-I-146 GitHub token check %i returns the shared result and saves only accepted tokens', async status => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
  const { setToken } = await import('./skillSources')
  await expect(state.handlers.get(SKILLS_SET_TOKEN)!({ sender: { id: 9 } }, { id: 'github', key: 'canary', requestId: 'github-save' })).resolves.toStrictEqual({ result: status === 200 ? 'saved' : status === 429 ? 'unreachable' : 'rejected' })
  expect(setToken).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
})

test('phase17 T-I-146 clearing a rejected GitHub token clears its attention mark', async () => {
  const { keyHealth, setKeyHealth } = await import('../../main/keyHealth')
  const { setToken } = await import('./skillSources')
  setKeyHealth('github', 'needsAttention')
  try {
    const set = state.handlers.get(SKILLS_SET_TOKEN)!
    await expect(set({ sender: { id: 9 } }, { id: 'github', key: '' })).resolves.toStrictEqual({ result: 'saved' })
    expect(setToken).toHaveBeenCalledTimes(1)
    expect(keyHealth('github')).toBe('ok')
    setKeyHealth('github', 'needsAttention')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await set({ sender: { id: 9 } }, { id: 'github', key: 'canary', requestId: 'github-save' })
    expect(keyHealth('github')).toBe('ok')
  } finally {
    setKeyHealth('github', 'ok')
  }
})
