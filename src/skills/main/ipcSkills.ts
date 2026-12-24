import { englishT } from '../../shared/i18n'
import { SKILLS_SCOPE_READ, SKILLS_SCOPE_CHECK, SKILLS_SCOPE_CHANGE, SKILLS_SCOPE_CATALOG, SKILLS_SCOPE_FILE } from '../../shared/ipc-channels'
import { readSkillsSnapshot, rescanSkills, mutateSkills, catalogSkill, readCheckedFile, checkedSkill, serializeSkills } from './skillsService'
// =============================================================================
// IPC handlers for scoped skills, catalog browsing, and catalog sources.
// =============================================================================

import { initializeSkillsConfig } from './skillsConfig'
import { AUTH_CHANGED } from '../../shared/ipc-channels'
import { broadcastToAll } from '../../main/windowRegistry'
import { setKeyHealth } from '../../main/keyHealth'
import { checkKey } from '../../main/keyCheck'
import type { KeySaveRequest } from '../../shared/types'
import { ipcMain, shell } from 'electron'
import log from '../../main/logger'
import {
  SKILLS_GET_INDEX,
  SKILLS_REFRESH,
  SKILLS_GET_PREVIEW,
  SKILLS_REINSTALL_CATE_CLI,
  SKILLS_LIST_SOURCES,
  SKILLS_ADD_SOURCE,
  SKILLS_REMOVE_SOURCE,
  SKILLS_GET_TOKEN,
  SKILLS_SET_TOKEN,
} from '../../shared/ipc-channels'
import * as registry from './skillsRegistry'
import * as sources from './skillSources'
import { getRepoMeta } from './githubCrawl'
import type { SkillEntry, SkillsScope, SkillsMutation } from '../../shared/skills'
import { parseLocator } from '../../shared/runtimeLocator'
import { runtimes } from '../../main/runtime/runtimeManager'
import { windowFromEvent } from '../../main/windowRegistry'
import { syncWorkspaceSkills } from './skillsMirror'
import { listWorktreeCheckouts } from '../../main/worktreeContext'
import { reinstallCateCliSkill } from './seedWorkspaceCliSkill'
import type { MessageRef } from '../../shared/i18n'
import { MessageError, refOf } from '../../shared/i18n/messageError'

async function syncOpenWorktrees(
  baseCwd: string,
  workspaceId: string | undefined,
  ownerWindowId: number | undefined,
): Promise<string[]> {
  if (!workspaceId) return []
  const { runtimeId, path } = parseLocator(baseCwd)
  if (!path) return []
  try {
    const runtime = runtimes.resolve(runtimeId)
    const worktrees = await listWorktreeCheckouts(baseCwd, runtime, {
      ownerWindowId,
      scopeId: workspaceId,
    })
    const results = await Promise.all(
      worktrees.map((worktree) => syncWorkspaceSkills(baseCwd, worktree)),
    )
    return results.flatMap((result) => result.warnings)
  } catch (err) {
    log.warn('[ipc.skills] worktree sync failed: %O', err)
    return []
  }
}

// One-shot failure injection for built-app tests; inert outside the E2E harness.
function failSkillsE2E(operation: string): void {
  if (process.env.CATE_E2E !== '1' || process.env.CATE_E2E_SKILLS_FAIL_NEXT !== operation) return
  delete process.env.CATE_E2E_SKILLS_FAIL_NEXT
  throw new Error(englishT('settings:skillRequests.actionFailed', { action: String(operation) }))
}

/** A failed reply: the English detail, plus the message to show when the
 *  failure is one of ours. */
function failed(error: unknown): { ok: false; error: string; messageRef?: MessageRef } {
  const ref = refOf(error)
  const text = error instanceof Error ? error.message : String(error)
  return ref ? { ok: false, error: text, messageRef: ref } : { ok: false, error: text }
}

export function registerSkillHandlers(): void {
  initializeSkillsConfig()
  const reply = async <T>(work: () => Promise<T>) => {
    try { return { ok: true as const, value: await work() } }
    catch (error) { return failed(error) }
  }
  ipcMain.handle(SKILLS_SCOPE_READ, (_event, scope: SkillsScope) => reply(() => readSkillsSnapshot(scope)))
  ipcMain.handle(SKILLS_SCOPE_CHECK, (_event, scope: SkillsScope) => reply(() => serializeSkills(scope, () => { failSkillsE2E('check'); return rescanSkills(scope) })))
  ipcMain.handle(SKILLS_SCOPE_CHANGE, (event, scope: SkillsScope, change: SkillsMutation) => reply(() => serializeSkills(scope, async () => {
    failSkillsE2E('change')
    const result=await mutateSkills(scope,change)
    if(scope.scope==='workspace')await syncOpenWorktrees(scope.cwd,scope.workspaceId,windowFromEvent(event)?.id)
    return result
  })))
  ipcMain.handle(SKILLS_SCOPE_CATALOG, (event, scope: SkillsScope, entry: SkillEntry, update = false) => reply(() => serializeSkills(scope, async () => {
    failSkillsE2E('catalog')
    const result = await catalogSkill(scope, entry, update)
    if (scope.scope === 'workspace') await syncOpenWorktrees(scope.cwd, scope.workspaceId, windowFromEvent(event)?.id)
    return result
  })))
  ipcMain.handle(SKILLS_SCOPE_FILE, (event, scope: SkillsScope, filePath: string, action: 'read' | 'open' | 'reveal') => reply(async () => {
    failSkillsE2E(action)
    const skill=await checkedSkill(scope, filePath)
    if (action === 'reveal') {
      if ((scope.scope === 'workspace'||skill.scope==='required') && parseLocator(scope.cwd).runtimeId !== 'local') throw new MessageError({ key: 'settings:ai.skills.errors.revealLocalOnly' }, 'reveal-local-only')
      shell.showItemInFolder(filePath)
      return { content: '', locator: filePath }
    }
    return readCheckedFile(scope, filePath, action === 'open' ? windowFromEvent(event)?.id : undefined)
  }))

  ipcMain.handle(SKILLS_GET_INDEX, async () => {
    try {
      return await registry.getMergedIndex()
    } catch (err) {
      log.warn('[ipc.skills] getIndex failed: %O', err)
      return []
    }
  })

  ipcMain.handle(SKILLS_REFRESH, async () => {
    registry.refresh()
    return registry.getMergedIndex()
  })

  ipcMain.handle(SKILLS_GET_PREVIEW, async (_e, entry: SkillEntry) => {
    try {
      return await registry.getPreview(entry)
    } catch (err) {
      log.warn('[ipc.skills] getPreview failed: %O', err)
      return ''
    }
  })



  ipcMain.handle(SKILLS_REINSTALL_CATE_CLI, async (event, cwd: string, workspaceId?: string) => {
    try {
      const ownerWindowId = windowFromEvent(event)?.id
      const access = workspaceId ? { scopeId: workspaceId, ownerWindowId } : undefined
      const installedTargets = await reinstallCateCliSkill(cwd, access)
      const warnings = await syncOpenWorktrees(cwd, workspaceId, ownerWindowId)
      return { ok: true as const, installedTargets, warnings }
    } catch (err) {
      return failed(err)
    }
  })




  ipcMain.handle(SKILLS_LIST_SOURCES, async () => sources.listSources())

  ipcMain.handle(SKILLS_ADD_SOURCE, async (_e, repo: string, opts?: { ref?: string; path?: string }) => {
    try {
      await getRepoMeta(repo, sources.getToken())
      const source = sources.addSource(repo, opts)
      registry.refresh()
      return { ok: true as const, source }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(SKILLS_REMOVE_SOURCE, async (_e, id: string) => {
    sources.removeSource(id)
    registry.refresh()
    return { ok: true as const }
  })

  ipcMain.handle(SKILLS_GET_TOKEN, async () => ({ hasToken: !!sources.getToken() }))

  ipcMain.handle(SKILLS_SET_TOKEN, async (event, { key: token, ...options }: KeySaveRequest) => {
    if (token) {
      const checked = await checkKey('github', token, options.requestId ?? crypto.randomUUID(), event.sender.id, options.skipCheck)
      if (checked.result !== 'saved') return checked
    }
    try { sources.setToken(token ?? undefined) } catch {
      return { ok: false as const, code: 'write-failed' as const, messageRef: { key: 'settings:connections.key.saveFailed' as const } }
    }
    // A checked token starts out healthy; a cleared token has no health mark to show.
    setKeyHealth('github', 'ok')
    broadcastToAll(AUTH_CHANGED)
    registry.refresh()
    return { result: 'saved' as const }
  })
}
