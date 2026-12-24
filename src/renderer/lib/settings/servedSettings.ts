// =============================================================================
// Which server's settings this window shows (Always-On Server REQ-026; Build
// Spec C-18, §H.5 Option A, Q-26 and Q-27): the server of the workspace in
// front. Asked again when another workspace comes to the front, when a
// workspace's server identity is recorded (a join), and when main says the
// server's settings changed or the server came or went. Working locally: none.
// =============================================================================

import { useAppStore } from '../../stores/appStore'
import { setServedSettings } from '../../stores/settingsStore'
import type { ServedSettingsView } from '../../../shared/types'

interface ServedSettingsApi {
  servedSettingsGet?: (workspaceId: string) => Promise<ServedSettingsView | null>
  onServedSettingsChanged?: (callback: (event: { serverId: string }) => void) => () => void
}

function frontKey(): string {
  const state = useAppStore.getState()
  const id = state.selectedWorkspaceId
  const workspace = id ? state.workspaces.find((w) => w.id === id) : undefined
  const connection = workspace?.connection
  const serverId = connection && connection.kind === 'server' ? connection.serverId ?? '' : ''
  return `${id ?? ''}\n${serverId}`
}

const RETRIES = 10
const RETRY_MS = 300

/** Once per window; returns the stop. */
export function installServedSettings(api: ServedSettingsApi | undefined = (globalThis as { window?: { electronAPI?: ServedSettingsApi } }).window?.electronAPI): () => void {
  if (!api?.servedSettingsGet) return () => {}
  let asked = 0
  let stopped = false
  let retry: ReturnType<typeof setTimeout> | null = null
  const ask = (tries = 0) => {
    if (retry) { clearTimeout(retry); retry = null }
    const turn = ++asked
    const id = useAppStore.getState().selectedWorkspaceId
    if (!id) { setServedSettings(null); return }
    api.servedSettingsGet!(id)
      .then((view) => {
        if (stopped || turn !== asked) return
        setServedSettings(view ?? null)
        // The join's server identity reaches main just after this window has it:
        // ask again shortly while main doesn't know the workspace as joined yet.
        if (!view && frontKey().split('\n')[1] && tries < RETRIES) retry = setTimeout(() => ask(tries + 1), RETRY_MS)
      })
      .catch(() => { if (!stopped && turn === asked) setServedSettings(null) })
  }
  let key = frontKey()
  ask()
  const stopApp = useAppStore.subscribe(() => {
    const next = frontKey()
    if (next === key) return
    key = next
    ask()
  })
  const stopChanged = api.onServedSettingsChanged?.(() => ask())
  return () => {
    stopped = true
    if (retry) clearTimeout(retry)
    stopApp()
    stopChanged?.()
  }
}
