import { storeReference, resolveReference } from '../shared/workspaceReference'
import { englishT } from '../shared/i18n'
import fs from 'node:fs'
import path from 'node:path'
import { ipcMain } from 'electron'
import { createJsonStateFile, type JsonStateFile } from './jsonStateFile'
import { quarantineCorruptFile } from './quarantineCorruptFile'
import {
  normalizeWorkspaceConfig,
  resolveWorkspaceConfig,
  validExclusion,
  worktreeLinkError,
  type WorkspaceConfigFile,
  type ResolvedWorkspaceConfig,
  type WorkspaceConfigChange,
  type WorkspaceConfigSnapshot,
} from '../shared/workspaceConfig'
import { parseLocator, isLocalLocator } from '../shared/runtimeLocator'
import { workspaceFileRuntime } from './workspaceFileRuntime'
import { getWorkspaceInfo, workspaceUsingRoot } from './workspaceManager'
import { broadcastToAll } from './windowRegistry'
import { runtimes } from './runtime/runtimeManager'
import { KeyedLock } from './keyedLock'
import {
  WORKSPACE_CONFIG_DISMISS_CORRUPT,
  WORKSPACE_CONFIG_GET,
  WORKSPACE_CONFIG_CHANGE,
  WORKSPACE_CONFIG_CHANGED,
} from '../shared/ipc-channels'
import type { MessageRef } from '../shared/i18n'
import { PROJECT_DIR } from '../shared/brandFolders'

const local = new Map<string, JsonStateFile<WorkspaceConfigFile>>()
const cached = new Map<string, WorkspaceConfigFile>()
const corrupt = new Map<string, string>()
const corruptKeepingValues = new Set<string>()
const pending = new KeyedLock()
const folderless = new Map<string, WorkspaceConfigFile>()
const forwarded = new WeakMap<object, Map<string, string>>()
const listeners = new Set<(root: string, config: ResolvedWorkspaceConfig) => void>()
export function subscribeWorkspaceConfig(
  listener: (root: string, config: ResolvedWorkspaceConfig) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(root: string): void {
  const config = getWorkspaceConfig(root)
  const workspace = workspaceUsingRoot(root)
  if (workspace)
    broadcastToAll(WORKSPACE_CONFIG_CHANGED, {
      workspaceId: workspace.id,
      config,
      corruptBackup: corrupt.get(root),
      corruptKeepingValues: corruptKeepingValues.has(root),
    })
  for (const listener of listeners) listener(root, config)
  forwardExclusions(root, config)
}
function forwardExclusions(root: string, config: ResolvedWorkspaceConfig): void {
  const { runtimeId, path: hostRoot } = parseLocator(root)
  if (runtimes.isConnected(runtimeId)) {
    const runtime = runtimes.resolve(runtimeId)
    const roots = forwarded.get(runtime) ?? new Map<string, string>()
    forwarded.set(runtime, roots)
    const encoded = JSON.stringify(config.files.excluded)
    if (roots.get(hostRoot) !== encoded) {
      roots.set(hostRoot, encoded)
      void runtime
        .setExclusions(hostRoot, config.files.excluded)
        .catch(() => roots.delete(hostRoot))
    }
  }
}
function localStore(root: string): JsonStateFile<WorkspaceConfigFile> {
  let store = local.get(root)
  if (!store) {
    store = createJsonStateFile({
      filename: 'workspace-config.json',
      dir: path.join(root, PROJECT_DIR),
      pollIntervalMs: 1000,
      defaults: { version: 1 } as WorkspaceConfigFile,
      normalize: normalizeWorkspaceConfig,
      onInvalidExternal: () => {
        corruptKeepingValues.add(root)
        publish(root)
      },
      beforeInvalidExternalWrite: (file) => {
        const backup = quarantineCorruptFile(file)
        if (!backup) throw new Error(englishT('workspaceConfig:configStore.invalidConfigBackupFailed'))
        corrupt.set(root, path.basename(backup))
        corruptKeepingValues.add(root)
      },
      onCorrupt: (file) => {
        const backup = quarantineCorruptFile(file)
        if (backup) corrupt.set(root, path.basename(backup))
      },
    })
    local.set(root, store)
    store.load()
    store.startWatching(() => publish(root))
  }
  return store
}
/** Synchronous consumer view; remote roots are loaded on open/connect. */
export function getWorkspaceConfig(root: string): ResolvedWorkspaceConfig {
  const config = resolveWorkspaceConfig(
    root && isLocalLocator(root) ? localStore(root).get() : (cached.get(root) ?? { version: 1 })
  )
  const image = config.appearance.backgroundImage
  if (image && root && !image.startsWith('builtin:')) config.appearance.backgroundImage = resolveReference(root, image) ?? ''
  return config
}
export async function loadWorkspaceConfig(root: string): Promise<ResolvedWorkspaceConfig> {
  if (isLocalLocator(root)) {
    const config = getWorkspaceConfig(root)
    forwardExclusions(root, config)
    return config
  }
  const { runtime, path: hostRoot } = workspaceFileRuntime(root)
  const file = path.posix.join(hostRoot, `${PROJECT_DIR}/workspace-config.json`)
  const raw = await runtime.file.readFile(file).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  })
  let value: WorkspaceConfigFile = { version: 1 }
  if (raw) {
    try {
      value = normalizeWorkspaceConfig(JSON.parse(raw))
    } catch {
      const backup = `${file}.corrupt-${Date.now()}`
      await runtime.file.rename(file, backup)
      corrupt.set(root, path.posix.basename(backup))
    }
  }
  cached.set(root, value)
  const config = getWorkspaceConfig(root)
  forwardExclusions(root, config)
  return config
}
export async function saveWorkspaceConfig(root: string, value: WorkspaceConfigFile): Promise<void> {
  const config = normalizeWorkspaceConfig(value)
  if (JSON.stringify(getWorkspaceConfig(root)) === JSON.stringify(resolveWorkspaceConfig(config)))
    return
  const image = config.appearance?.backgroundImage
  if (config.appearance && image && !image.startsWith('builtin:')) config.appearance.backgroundImage = storeReference(root, image)
  if (isLocalLocator(root)) localStore(root).setSync(config)
  else {
    const { runtime, path: hostRoot } = workspaceFileRuntime(root)
    const dir = path.posix.join(hostRoot, PROJECT_DIR)
    await runtime.file.mkdir(dir)
    const file = path.posix.join(dir, 'workspace-config.json')
    const tmp = `${file}.${Date.now()}.tmp`
    try {
      await runtime.file.writeFile(tmp, JSON.stringify(config, null, 2))
      await runtime.file.rename(tmp, file)
    } catch (error) {
      await runtime.file.remove(tmp).catch(() => {})
      throw error
    }
    cached.set(root, config)
    await loadWorkspaceConfig(root)
  }
  publish(root)
}
/** Loads a workspace's file once its folder is reachable, and writes in the background
 *  chosen while it had no folder. Runs in the workspace's write queue so it can't race
 *  another change to the same file. */
export function attachWorkspaceConfig(workspaceId: string, root: string): Promise<void> {
  return serializeWorkspaceConfig(root, async () => {
    const memory = folderless.get(workspaceId)
    if (memory) {
      const existing = await loadWorkspaceConfig(root)
      await saveWorkspaceConfig(root, {
        ...existing,
        appearance: { ...existing.appearance, ...memory.appearance },
      })
      folderless.delete(workspaceId)
    } else await loadWorkspaceConfig(root)
  })
}
export function releaseWorkspaceConfig(workspaceId: string, root: string): void {
  local.get(root)?.stopWatching()
  local.delete(root)
  cached.delete(root)
  corrupt.delete(root)
  corruptKeepingValues.delete(root)
  folderless.delete(workspaceId)
}
export async function workspaceConfigSnapshot(
  workspaceId: string
): Promise<WorkspaceConfigSnapshot> {
  const workspace = getWorkspaceInfo(workspaceId)
  if (!workspace?.rootPath)
    return {
      config: resolveWorkspaceConfig(folderless.get(workspaceId) ?? { version: 1 }),
      editable: false,
      reason: 'no-folder',
    }
  const root = workspace.rootPath
  const { runtimeId } = parseLocator(root)
  const reason =
    isLocalLocator(root) && !fs.existsSync(root)
      ? 'missing-folder'
      : !isLocalLocator(root) && !runtimes.isConnected(runtimeId)
        ? 'disconnected'
        : undefined
  const config = reason ? getWorkspaceConfig(root) : await loadWorkspaceConfig(root)
  return {
    config,
    editable: !reason,
    ...(reason ? { reason } : {}),
    ...(corrupt.has(root) ? { corruptBackup: corrupt.get(root) } : {}),
    ...(corruptKeepingValues.has(root) ? { corruptKeepingValues: true } : {}),
  }
}
/** All mutations of one workspace file share this queue, including Skills. */
export function serializeWorkspaceConfig<T>(root: string, work: () => Promise<T>): Promise<T> {
  return pending.run(root, work)
}
export function dismissWorkspaceConfigCorruption(workspaceId: string): void {
  const root = getWorkspaceInfo(workspaceId)?.rootPath
  if (root) {
    corrupt.delete(root)
    corruptKeepingValues.delete(root)
  }
}
export function registerWorkspaceConfigHandlers(): void {
  ipcMain.handle(WORKSPACE_CONFIG_DISMISS_CORRUPT, (_event, workspaceId: string) =>
    dismissWorkspaceConfigCorruption(workspaceId)
  )
  ipcMain.handle(WORKSPACE_CONFIG_GET, (_event, { workspaceId }: { workspaceId: string }) =>
    workspaceConfigSnapshot(workspaceId)
  )
  ipcMain.handle(
    WORKSPACE_CONFIG_CHANGE,
    (_event, { workspaceId, change }: { workspaceId: string; change: WorkspaceConfigChange }) => {
      const rootKey = getWorkspaceInfo(workspaceId)?.rootPath || workspaceId
      const operation = serializeWorkspaceConfig(rootKey, async () => {
        if (!getWorkspaceInfo(workspaceId))
          return {
            ok: false as const,
            code: 'not-editable' as const,
            messageRef: { key: 'workspaceConfig:saveFailed' } satisfies MessageRef,
          }
        const snapshot = await workspaceConfigSnapshot(workspaceId)
        const root = getWorkspaceInfo(workspaceId)?.rootPath
        const failure = (code: 'not-editable' | 'invalid' | 'write-failed') => ({
          ok: false as const,
          code,
          messageRef: { key: 'workspaceConfig:saveFailed' } satisfies MessageRef,
        })
        if (
          !change ||
          !change.value ||
          typeof change.value !== 'object' ||
          Array.isArray(change.value) ||
          !['appearance', 'skills', 'externalTools', 'files', 'voice', 'chats', 'terminalAgents', 'worktrees'].includes(
            change.section
          )
        )
          return failure('invalid')
        const normalizedPatch = normalizeWorkspaceConfig({
          version: 1,
          [change.section]: change.value,
        })[change.section]
        const canonical = (value: unknown): string =>
          JSON.stringify(value, (_key, entry) =>
            entry && typeof entry === 'object' && !Array.isArray(entry)
              ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)))
              : entry
          )
        for (const [key, value] of Object.entries(change.value)) {
          if (
            !normalizedPatch ||
            canonical((normalizedPatch as Record<string, unknown>)[key]) !== canonical(value)
          )
            return failure('invalid')
        }
        if (
          !snapshot.editable &&
          !(snapshot.reason === 'no-folder' && change.section === 'appearance')
        )
          return failure('not-editable')
        if (
          change.section === 'files' &&
          change.value.excluded?.some((name) => !validExclusion(name))
        )
          return failure('invalid')
        if (
          change.section === 'worktrees' &&
          change.value.links?.some((name) => worktreeLinkError(name))
        )
          return failure('invalid')
        const config = normalizeWorkspaceConfig({
          ...snapshot.config,
          [change.section]: { ...snapshot.config[change.section], ...change.value },
        })
        try {
          if (root) await saveWorkspaceConfig(root, config)
          else {
            folderless.set(workspaceId, { version: 1, appearance: config.appearance })
            broadcastToAll(WORKSPACE_CONFIG_CHANGED, {
              workspaceId,
              config: resolveWorkspaceConfig(config),
            })
          }
          return { ok: true as const }
        } catch {
          return failure('write-failed')
        }
      }).catch(() => ({
        ok: false as const,
        code: 'write-failed' as const,
        messageRef: { key: 'workspaceConfig:saveFailed' } satisfies MessageRef,
      }))
      return operation
    }
  )
}
