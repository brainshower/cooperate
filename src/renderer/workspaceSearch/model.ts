import type { WorkspaceSearchKind, WorkspaceSearchOptions, WorkspaceSearchResult } from '../../shared/workspaceSearch'

export type SearchMode = 'ranked' | 'text'

export interface SearchSession {
  query: string
  mode: SearchMode
  includes: string[]
  excludes: string[]
  isRegex: boolean
  matchCase: boolean
  wholeWord: boolean
  respectIgnore: boolean
  /** Only these kinds of results; empty = all. */
  kinds: WorkspaceSearchKind[]
  /** Of extension results, only these extensions'; empty = every extension. */
  extensions: string[]
  /** Archived boards, cards, maps and map items too. */
  includeArchived: boolean
  limit: number
  cursor?: string
  results?: WorkspaceSearchResult
}

let lastMode: SearchMode = 'ranked'

export function rememberOverlayMode(mode: SearchMode): void {
  lastMode = mode
}

export function createSearchSession(initial: Partial<SearchSession> = {}): SearchSession {
  const mode = initial.mode ?? lastMode
  return {
    query: initial.query ?? '',
    mode,
    includes: [...(initial.includes ?? [])],
    excludes: [...(initial.excludes ?? [])],
    isRegex: initial.isRegex ?? false,
    matchCase: initial.matchCase ?? false,
    wholeWord: initial.wholeWord ?? false,
    respectIgnore: initial.respectIgnore ?? true,
    kinds: [...(initial.kinds ?? [])],
    extensions: [...(initial.extensions ?? [])],
    includeArchived: initial.includeArchived ?? false,
    limit: initial.limit ?? 20,
    ...(initial.cursor !== undefined ? { cursor: initial.cursor } : {}),
    ...(initial.results !== undefined ? { results: initial.results } : {}),
  }
}

export function searchOptionsFor(session: SearchSession): WorkspaceSearchOptions {
  const common = {
    query: session.query,
    limit: session.limit,
    ...(session.cursor !== undefined ? { cursor: session.cursor } : {}),
    includes: [...session.includes],
    excludes: [...session.excludes],
    respectIgnore: session.respectIgnore,
    ...(session.kinds.length ? { kinds: [...session.kinds] } : {}),
    ...(session.kinds.includes('extension') && session.extensions.length ? { extensions: [...session.extensions] } : {}),
    ...(session.includeArchived ? { includeArchived: true } : {}),
  }

  if (session.mode === 'ranked') return { ...common, mode: 'rank' }
  return {
    ...common,
    mode: session.isRegex ? 'regex' : 'literal',
    matchCase: session.matchCase,
    wholeWord: session.wholeWord,
  }
}
