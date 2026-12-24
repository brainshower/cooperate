// =============================================================================
// App Store — remote workspace + runtime lifecycle slice.
// =============================================================================

import log from '../../lib/logger'
import { errorMessage } from '../../lib/errorMessage'
import type { AppSet, AppGet, AppStoreActions } from './types'
import {
  syncUpdateToMain,
  applyWorkspaceInfo,
  hydrateWorkspaceFromDisk,
} from './helpers'
import { workspaceDisplayName } from '../../lib/fs/displayPath'
import { ensureProjectTrusted } from '../workspaceTrustStore'
import { ownsMainWorkspace } from '../../lib/workspace/mainWorkspaceOwnership'
import { requestSessionSaveNow } from '../../lib/workspace/sessionSaveNow'
import { releaseStartWorkspace } from '../../lib/workspace/startWorkspace'
import { isDefaultWorkspaceName } from '../../../shared/defaultTitles'
import { t } from '../../../shared/i18n'
import {
  isRemoteRuntimeConnection,
  runtimeConnectionLabel,
} from '../../../shared/runtimeConnection'
import type { RuntimeStatusEvent } from '../../../shared/types'
import {
  connectionAddresses,
  findSameServerWorkspace,
  joinRecordChanged,
  recordJoin,
  withAddressAdded,
  withAddressWorked,
  type ServerConnection,
} from '../../../shared/workspaceEntry'

type RemoteSliceActions = Pick<
  AppStoreActions,
  | 'setWorkspaceRootPath'
  | 'connectRemoteWorkspace'
  | 'ensureWorkspaceRuntime'
  | 'retryRuntime'
  | 'installRuntime'
  | 'setWorkspaceRuntimePhase'
  | 'applyRuntimeStatus'
  | 'setLocalRuntimePhase'
  | 'removeFromServer'
  | 'updateServer'
  | 'serverActivity'
  | 'saveServerConnection'
  | 'checkServerAddress'
  | 'addServerAddress'
>

export function createRemoteSlice(set: AppSet, get: AppGet): RemoteSliceActions {
  return {
    async setWorkspaceRootPath(wsId, rootPath) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!ws || !ownsMainWorkspace(wsId)) return false

      // Don't open the same folder twice in this instance. Two tabs on one root
      // would share its .cooperate/workspace.json + session.json and clobber each
      // other's autosave. The project lock can't catch this — it's keyed on pid,
      // so two tabs in the SAME process always re-acquire it. Redirect to the
      // workspace that already has this folder instead of duplicating it. (Main
      // backstops this with a DUPLICATE_ROOT check on the resolved path, below.)
      const duplicate = get().workspaces.find((w) => w.id !== wsId && w.rootPath === rootPath)
      if (duplicate) {
        // Just focus the existing one. selectWorkspace already discards a
        // never-rooted outgoing tab on switch, so the empty workspace we were
        // about to fill is cleaned up; an already-rooted one is left untouched.
        get().selectWorkspace(duplicate.id)
        return false
      }

      // The trust gate, on the one path that turns a folder into an open local
      // workspace. Declining means the workspace stays where it was — nothing in
      // the folder is read and no panel from its layout is restored.
      // (Checked after the duplicate redirect: an already-open folder is one the
      // user has already vouched for, so re-asking would be noise.)
      if (!(await ensureProjectTrusted(rootPath))) return false

      // A test copy's start workspace given a folder of its own is a workspace like any other.
      releaseStartWorkspace(wsId)
      const folderName = workspaceDisplayName(rootPath) || rootPath
      const desiredName = isDefaultWorkspaceName(ws) ? folderName : ws.name
      // Apply optimistically so any panel created synchronously after this call
      // (e.g. a terminal spawned right after picking a folder)
      // sees the new rootPath and uses it as cwd instead of falling back to $HOME.
      set((state) => ({
        workspaces: state.workspaces.map((candidate) => {
          if (candidate.id !== wsId) return candidate
          return {
            ...candidate,
            rootPath,
            name: desiredName,
            nameIsDefault: false,
            isRootPathPending: true,
            rootPathError: null,
          }
        }),
      }))
      return syncUpdateToMain(wsId, { rootPath, name: desiredName, nameIsDefault: false }).then((result) => {
        if (!result?.ok) {
          const message = errorMessage(result?.error, t('workspace:workspaceTab.rootUpdateFailed'))
          set((state) => ({
            workspaces: state.workspaces.map((candidate) => (
              candidate.id === wsId && candidate.rootPath === rootPath
                ? {
                    ...candidate,
                    rootPath: ws.rootPath,
                    name: ws.name,
                    nameIsDefault: ws.nameIsDefault,
                    isRootPathPending: false,
                    rootPathError: message,
                  }
                : candidate
            )),
          }))
          const conflictingId = result?.error?.conflictingWorkspaceId
          if (conflictingId) void get().selectWorkspace(conflictingId)
          log.warn('[workspace-sync] Update rejected:', message)
          return false
        }
        set((state) => ({
          workspaces: state.workspaces.map((candidate) => (
            candidate.id === wsId
              ? applyWorkspaceInfo(candidate, result.workspace)
              : candidate
          )),
        }))
        // Just pointed a (local) workspace at a folder — load its saved .cooperate/
        // layout if it has one. Awaited so a caller that then spawns a terminal
        // does so only after any restore (matching app-startup ordering).
        return hydrateWorkspaceFromDisk(wsId).then(() => true)
      })
    },

    setWorkspaceRuntimePhase(wsId, phase, error) {
      const clean = error == null ? null : errorMessage(error)
      set((state) => ({
        workspaces: state.workspaces.map((c) =>
          c.id === wsId ? { ...c, runtime: { phase, ...(clean != null ? { error: clean } : {}) } } : c,
        ),
      }))
    },

    applyRuntimeStatus(wsId, event) {
      const clean = event.messageRef || event.message != null ? errorMessage(event.messageRef ? event : event.message) : null
      set((state) => ({
        workspaces: state.workspaces.map((c) => {
          if (c.id !== wsId) return c
          // A snapshot read after a live event must not take the window back.
          if (event.seq !== undefined && c.runtime?.seq !== undefined && event.seq < c.runtime.seq) return c
          return {
            ...c,
            runtime: {
              phase: event.phase,
              ...(clean != null ? { error: clean } : {}),
              ...(event.seq !== undefined ? { seq: event.seq } : {}),
              ...(event.droppedAt !== undefined ? { droppedAt: event.droppedAt } : {}),
              ...(event.nextAttemptAt !== undefined ? { nextAttemptAt: event.nextAttemptAt } : {}),
              ...(event.attempting !== undefined ? { attempting: event.attempting } : {}),
              ...(event.incompatible ? { incompatible: event.incompatible } : {}),
              ...(event.updateNeeded ? { updateNeeded: event.updateNeeded } : {}),
              ...(event.quit !== undefined ? { quit: event.quit } : {}),
              ...(event.asleep !== undefined ? { asleep: event.asleep } : {}),
              ...(event.networkBlock ? { networkBlock: event.networkBlock } : {}),
              ...(event.signIn ? { signIn: event.signIn } : {}),
              ...(event.server ? { server: event.server } : {}),
            },
          }
        }),
      }))
      recordJoinedServer(get, wsId, event)
    },

    async checkServerAddress(wsId, address) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (ws?.connection?.kind !== 'server') return 'unreachable'
      try {
        return await window.electronAPI.runtimeCheckAddress(ws.connection, address)
      } catch (err) {
        log.warn('[runtime] address check failed:', err instanceof Error ? err.message : String(err))
        return 'unreachable'
      }
    },

    async addServerAddress(wsId, address) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (ws?.connection?.kind !== 'server') return false
      return get().saveServerConnection(wsId, withAddressAdded(ws.connection, address))
    },

    async saveServerConnection(wsId, connection) {
      set((state) => ({
        workspaces: state.workspaces.map((c) => (c.id === wsId ? { ...c, connection } : c)),
      }))
      const result = await syncUpdateToMain(wsId, { connection })
      requestSessionSaveNow()
      return !!result?.ok
    },

    setLocalRuntimePhase(phase) {
      set({ localRuntimePhase: phase })
    },

    async connectRemoteWorkspace(wsId, spec) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!ws) return false
      let res
      try {
        res = await window.electronAPI.runtimeConnect(spec)
      } catch (err) {
        log.warn('[runtime] connect failed:', err instanceof Error ? err.message : String(err))
        return false
      }
      if (!res?.ok) {
        log.warn('[runtime] connect failed:', res?.error ?? 'unknown')
        return false
      }

      const label = runtimeConnectionLabel(spec)
      const desiredName = isDefaultWorkspaceName(ws) ? label : ws.name
      // Store rootPath + connection FIRST so the probe's RUNTIME_STATUS phases
      // (keyed by runtimeId) can match this workspace.
      set((state) => ({
        workspaces: state.workspaces.map((c) =>
          c.id === wsId ? { ...c, rootPath: res!.rootPath, name: desiredName, nameIsDefault: false } : c,
        ),
      }))
      const result = await syncUpdateToMain(wsId, {
        rootPath: res.rootPath,
        name: desiredName,
        nameIsDefault: false,
        connection: res.connection,
      })
      if (!result?.ok) {
        set((state) => ({
          workspaces: state.workspaces.map((candidate) => (
            candidate.id === wsId && candidate.rootPath === res.rootPath
              ? { ...candidate, rootPath: ws.rootPath, name: ws.name, nameIsDefault: ws.nameIsDefault }
              : candidate
          )),
        }))
        const conflictingId = result?.error?.conflictingWorkspaceId
        if (conflictingId && get().workspaces.some((candidate) => candidate.id === conflictingId)) {
          void get().selectWorkspace(conflictingId)
        }
        log.warn('[runtime] register failed:', result?.error?.message ?? 'unknown')
        return false
      }
      set((state) => ({
        workspaces: state.workspaces.map((c) => (c.id === wsId ? applyWorkspaceInfo(c, result.workspace) : c)),
      }))
      // Save the session now: the autosave's debounce keeps waiting while the
      // connect's statuses arrive, and a reload before it lands would lose the
      // workspace (Remote Connection REQ-002, T-U-23.1.06). Nothing of the
      // folder has been read: only the record is kept.
      requestSessionSaveNow()
      // Probe to drive the phase. Main reports connected / missing / unreachable;
      // we never set the phase ourselves. (A fresh remote with no daemon lands in
      // 'missing' → the canvas lock offers Install.) From the form: a server it
      // can't reach shows can't reach, not an automatic retry (REQ-006 AC5).
      await get().ensureWorkspaceRuntime(wsId, { origin: 'form' })
      // Same gate as the local open, before anything is read out of the
      // folder's `.cooperate/`. Asked once the server is reached: a server app
      // answers "do you trust this folder" itself, once, for every screen
      // (Always-On Server REQ-026 AC5, GAP-044). A "no" takes the connection
      // back off the workspace, as if the connect had not been made.
      if (!(await ensureProjectTrusted(res.rootPath, res.connection))) {
        set((state) => ({
          workspaces: state.workspaces.map((candidate) => (
            candidate.id === wsId && candidate.rootPath === res.rootPath
              ? { ...candidate, rootPath: ws.rootPath, name: ws.name, nameIsDefault: ws.nameIsDefault, connection: ws.connection }
              : candidate
          )),
        }))
        await syncUpdateToMain(wsId, {
          rootPath: ws.rootPath ?? '',
          name: ws.name,
          nameIsDefault: ws.nameIsDefault,
          connection: ws.connection ?? { kind: 'local' },
        })
        requestSessionSaveNow()
        return false
      }
      // The same server and folder reached by another address: one workspace
      // (Always-On Server REQ-004 AC2). This one goes; the open one gains the
      // address and is shown, with its own canvas, chats and windows.
      if (await joinSameServerWorkspace(get, wsId)) return true
      // Runtime is live now, so its .cooperate/ (next to the remote repo) is
      // readable: load any saved layout for a reconnected workspace. Awaited so a
      // caller that then spawns a terminal does so only after the restore.
      await hydrateWorkspaceFromDisk(wsId)
      requestSessionSaveNow()
      return true
    },

    async ensureWorkspaceRuntime(wsId, opts) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!isRemoteRuntimeConnection(ws?.connection)) return true
      // Probe only. The phase (connecting → connected | missing | unreachable) is
      // emitted by the main process and lands via the RUNTIME_STATUS broadcast.
      // No client-side phase logic. Returns whether the runtime is now live.
      try {
        const res = opts?.origin
          ? await window.electronAPI.runtimeEnsure(ws.connection, { origin: opts.origin })
          : await window.electronAPI.runtimeEnsure(ws.connection)
        return !!res?.ok
      } catch (err) {
        log.warn('[runtime] ensure failed:', err instanceof Error ? err.message : String(err))
        return false
      }
    },

    // The "Retry"/"Reconnect" actions (lock overlay, terminal create failure).
    // Remote/WSL: re-probe the stored connection. LOCAL: relaunch the built-in
    // daemon — the only recovery when its startup connect failed (nothing else
    // re-runs it, so without this a local failure was dead until app restart).
    async retryRuntime(wsId) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (isRemoteRuntimeConnection(ws?.connection)) {
        return get().ensureWorkspaceRuntime(wsId)
      }
      try {
        const res = await window.electronAPI.runtimeRetryLocal()
        return !!res?.ok
      } catch (err) {
        log.warn('[runtime] local retry failed:', err instanceof Error ? err.message : String(err))
        return false
      }
    },

    async installRuntime(wsId) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!isRemoteRuntimeConnection(ws?.connection)) return false
      try {
        const res = await window.electronAPI.runtimeInstall(ws.connection)
        return !!res?.ok
      } catch (err) {
        log.warn('[runtime] install failed:', err instanceof Error ? err.message : String(err))
        return false
      }
    },

    async removeFromServer(wsId) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!isRemoteRuntimeConnection(ws?.connection)) return { ok: false, reason: 'failed', error: 'local-workspace' }
      try {
        // Main deletes the copies, then drives every workspace on that server
        // to its card through RUNTIME_STATUS.
        return await window.electronAPI.runtimeRemoveFromServer(ws.connection)
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        log.warn('[runtime] remove from server failed:', error)
        return { ok: false, reason: 'failed', error }
      }
    },

    async updateServer(wsId) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!isRemoteRuntimeConnection(ws?.connection)) return { ok: false, reason: 'failed', error: 'local-workspace' }
      try {
        return await window.electronAPI.runtimeUpdateServer(ws.connection)
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        log.warn('[runtime] update server failed:', error)
        return { ok: false, reason: 'failed', error }
      }
    },

    async serverActivity(wsId) {
      const ws = get().workspaces.find((w) => w.id === wsId)
      if (!isRemoteRuntimeConnection(ws?.connection)) return { terminals: 0, agentChats: 0 }
      try {
        return await window.electronAPI.runtimeServerActivity(ws.connection)
      } catch (err) {
        // Unknown is not "nothing running": the caller asks before it stops anything.
        log.warn('[runtime] server activity failed:', err instanceof Error ? err.message : String(err))
        return null
      }
    },
  }
}

/** A connected status of a joined server: the workspace records the server's
 *  identity (REQ-004 AC5) and puts the address that worked first (AC3). */
function recordJoinedServer(get: AppGet, wsId: string, event: RuntimeStatusEvent): void {
  if (event.phase !== 'connected' || !event.server?.serverId) return
  const ws = get().workspaces.find((w) => w.id === wsId)
  const connection = ws?.connection
  if (connection?.kind !== 'server' || connection.runtimeId !== event.runtimeId) return
  const next = recordJoin(connection, {
    serverId: event.server.serverId,
    ...(event.server.serverFolder ? { folder: event.server.serverFolder } : {}),
    ...(event.server.serverPlatform ? { platform: event.server.serverPlatform } : {}),
    ...(event.server.serverName ? { name: event.server.serverName } : {}),
    ...(event.server.address ? { address: event.server.address } : {}),
  })
  if (!joinRecordChanged(connection, next)) return
  void get().saveServerConnection(wsId, next)
}

/** After a Connect from the form: when another open workspace is the same
 *  server and folder, it gains this one's addresses (the one that just worked
 *  first), this one closes, and that one is shown. True when it did. */
async function joinSameServerWorkspace(get: AppGet, wsId: string): Promise<boolean> {
  const workspaces = get().workspaces
  const ws = workspaces.find((w) => w.id === wsId)
  const connection = ws?.connection
  if (connection?.kind !== 'server' || !connection.serverId) return false
  const other = findSameServerWorkspace(connection, workspaces.filter((w) => w.id !== wsId), (w) => w.connection)
  if (!other || other.connection?.kind !== 'server') return false
  const addresses = connectionAddresses(connection)
  let merged: ServerConnection = other.connection
  for (const address of addresses) merged = withAddressAdded(merged, address)
  merged = withAddressWorked(merged, addresses[0]!)
  log.info('[runtime] %s reaches the same server and folder as an open workspace; joining that one', runtimeConnectionLabel(connection))
  get().removeWorkspace(wsId)
  await get().saveServerConnection(other.id, merged)
  await get().selectWorkspace(other.id)
  // Not joined right now: join it (by its addresses, this one first). Already
  // joined: it stays as it is (asking again would put its older address first).
  if (ownsMainWorkspace(other.id) && other.runtime?.phase !== 'connected') await get().ensureWorkspaceRuntime(other.id)
  return true
}
