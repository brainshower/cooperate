// =============================================================================
// What counts as a change in an artifact (Requirements REQ-028, §7.3). A change
// is a difference, by value, between the artifact's current data and its
// baseline: the data block of the version on screen, or what the user last
// sent. What was clicked along the way does not matter. The delta the agent
// reads is an RFC 6902 JSON Patch from the baseline to the current data.
// =============================================================================

export type JsonPatchOperation =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: unknown }

/** What the user sent back (`changes.json`, §7.3) and what `changes` returns (§7.2). */
export interface ArtifactChanges {
  sentAt: string
  /** Null when the user added nothing. */
  note: string | null
  baseline: unknown
  delta: JsonPatchOperation[]
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Equal by value: key order never matters, array order does. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => deepEqual(item, b[index]))
  }
  if (!isObject(a) || !isObject(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]))
}

const pointer = (path: string, key: string | number) => `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`

/** The JSON Patch that turns `baseline` into `current`; empty when they are
 *  equal by value. Arrays are compared index by index: a longer one adds at
 *  its end, a shorter one removes from its end. */
export function jsonPatch(baseline: unknown, current: unknown, path = ''): JsonPatchOperation[] {
  if (deepEqual(baseline, current)) return []
  if (Array.isArray(baseline) && Array.isArray(current)) {
    const shared = Math.min(baseline.length, current.length)
    const operations = Array.from({ length: shared }, (_, index) => jsonPatch(baseline[index], current[index], pointer(path, index))).flat()
    for (let index = shared; index < current.length; index++) operations.push({ op: 'add', path: pointer(path, index), value: current[index] })
    // From the end, so each index still names the item it removes.
    for (let index = baseline.length - 1; index >= shared; index--) operations.push({ op: 'remove', path: pointer(path, index) })
    return operations
  }
  if (isObject(baseline) && isObject(current)) {
    const operations: JsonPatchOperation[] = []
    for (const key of Object.keys(baseline)) {
      if (!Object.prototype.hasOwnProperty.call(current, key)) operations.push({ op: 'remove', path: pointer(path, key) })
      else operations.push(...jsonPatch(baseline[key], current[key], pointer(path, key)))
    }
    for (const key of Object.keys(current)) {
      if (!Object.prototype.hasOwnProperty.call(baseline, key)) operations.push({ op: 'add', path: pointer(path, key), value: current[key] })
    }
    return operations
  }
  return [{ op: 'replace', path, value: current }]
}

// --- The baseline (REQ-028.4, .5) ------------------------------------------------

/** One viewer's data: what changes are measured against, and what is on screen.
 *  Null for an artifact with no data block, which never has changes (REQ-015.4). */
export interface ChangeState { baseline: unknown; current: unknown }

/** A version rendered (a new ready version, a reload): its data block is the
 *  baseline, whatever shape the one before had, and nothing is changed yet. */
export const versionRendered = (data: unknown): ChangeState => ({ baseline: data, current: data })

/** The frame reported the data after the user did something. */
export const dataReported = (state: ChangeState | null, value: unknown): ChangeState | null => state ? { ...state, current: value } : null

/** `sent` reached the agent: it is the baseline now, so nothing in it is sent
 *  again. What the user changed while it was on its way still counts. */
export const changesSent = (state: ChangeState | null, sent: unknown): ChangeState | null => state ? { ...state, baseline: sent } : null

/** The user gave the changes up: the viewer stops counting them. */
export const changesDiscarded = (state: ChangeState | null): ChangeState | null => state ? { ...state, current: state.baseline } : null

export const hasChanges = (state: ChangeState | null): state is ChangeState => !!state && !deepEqual(state.baseline, state.current)
