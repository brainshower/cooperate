// A new chat asked to start in Build an extension mode (Extensions REQ-004):
// the starter on the empty chat and the palette command both ask here, and the
// new-chat composer for that place turns the mode on and takes focus. The ask
// waits for a composer that has not mounted yet (a panel just created).
import { create } from 'zustand'

/** Where a new-chat composer lives: its Agent panel, or the sidebar chat of a workspace. */
export function buildExtensionStartKey(workspaceId: string, hostPanelId?: string): string {
  return hostPanelId ?? `sidebar:${workspaceId}`
}

export const useBuildExtensionStarts = create<{ waiting: Record<string, number> }>(() => ({ waiting: {} }))

export function startBuildExtension(key: string): void {
  useBuildExtensionStarts.setState(({ waiting }) => ({ waiting: { ...waiting, [key]: (waiting[key] ?? 0) + 1 } }))
}

/** Called by the composer once it has acted on the ask. */
export function buildExtensionStarted(key: string): void {
  useBuildExtensionStarts.setState(({ waiting }) => {
    if (!(key in waiting)) return { waiting }
    const { [key]: _done, ...rest } = waiting
    return { waiting: rest }
  })
}
