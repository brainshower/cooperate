// =============================================================================
// Ask the agent to fix, once per ready version (REQ-006.3): which version of
// each artifact a fix was already asked for. Kept outside the viewer and in
// local storage, so closing and reopening the viewer, switching workspace or
// restarting does not enable the button again on the same broken version.
// =============================================================================

import { create } from 'zustand'

const STORAGE_KEY = 'cate.artifacts.fixAskedFor'

/** The saved requests, or null when storage cannot be read (then this window's own copy is all there is). */
function stored(): Record<string, string> | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved as Record<string, unknown>).filter((pair): pair is [string, string] => typeof pair[1] === 'string'))
  } catch { return null }
}

function save(asked: Record<string, string>): void {
  try { window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(asked)) } catch { /* kept for this window only */ }
}

/** `asked`: the version a fix was sent for, saved. `sending`: the version a fix
 *  message is on its way for, in this window only, so a viewer that is closed
 *  and reopened meanwhile still shows the button disabled. */
export const useFixRequests = create<{ asked: Record<string, string>; sending: Record<string, string> }>(() => ({ asked: stored() ?? {}, sending: {} }))

// Every window saves to the one place. Another window's request or clean-up is
// taken over as it is saved, so a viewer here sees it and never writes over it.
if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', event => {
    if (event.key !== null && event.key !== STORAGE_KEY) return
    const saved = stored()
    if (saved) useFixRequests.setState({ asked: saved })
  })
}

const keyOf = (workspaceId: string, artifactId: string) => `${workspaceId}:${artifactId}`

/** What is saved now, by whichever window; a change is made to that, not to this window's older copy. */
const latest = () => stored() ?? useFixRequests.getState().asked

/** The version a fix was asked for, if any. */
export function fixAskedFor(workspaceId: string, artifactId: string): string | undefined {
  return useFixRequests.getState().asked[keyOf(workspaceId, artifactId)]
}

/** A fix was sent for this version (`version` is the ready hash, or a marker for a lost copy).
 *  A message that arrives after another version's fix was asked for, or while
 *  one is on its way, leaves that request in place: the other one is newer. */
export function markFixAsked(workspaceId: string, artifactId: string, version: string): void {
  const key = keyOf(workspaceId, artifactId)
  const saved = latest()[key]
  const sending = useFixRequests.getState().sending[key]
  if ((saved !== undefined && saved !== version) || (sending !== undefined && sending !== version)) return
  const asked = { ...latest(), [key]: version }
  useFixRequests.setState({ asked })
  save(asked)
}

/** Forgets a request once the artifact has moved on to another version. */
export function clearFixAsked(workspaceId: string, artifactId: string): void {
  const key = keyOf(workspaceId, artifactId)
  const saved = latest()
  if (!(key in saved) && !(key in useFixRequests.getState().asked)) return
  const { [key]: _gone, ...asked } = saved
  useFixRequests.setState({ asked })
  save(asked)
}

/** A fix message for this version is on its way, or (`onItsWay` false) no longer
 *  is. The end of one version's message leaves a later version's marker alone. */
export function markFixSending(workspaceId: string, artifactId: string, version: string, onItsWay = true): void {
  const key = keyOf(workspaceId, artifactId)
  const { [key]: was, ...sending } = useFixRequests.getState().sending
  if (!onItsWay && was !== version) return
  useFixRequests.setState({ sending: onItsWay ? { ...sending, [key]: version } : sending })
}
