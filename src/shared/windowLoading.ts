/** What one window is doing: loading what it shows, being used, or neither. */
export type WindowLoading = 'loading' | 'working' | 'quiet'

/** The busiest of several windows. */
export function busiest(states: Iterable<WindowLoading>): WindowLoading {
  let found: WindowLoading = 'quiet'
  for (const state of states) {
    if (state === 'loading') return state
    if (state === 'working') found = state
  }
  return found
}
