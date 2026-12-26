export interface WindowWorkspaceLabel {
  tab?: string
  workspaceId?: string
  name?: string
  folder?: string
}

export interface WindowSwitcherRow {
  workspaceId?: string
  windowId?: number
  /** Opaque row id within this switcher session. */
  id: number
  name: string
  folder?: string
  number?: number
}

export interface WindowSwitcherView {
  sessionId: number
  rows: WindowSwitcherRow[]
  currentId: number
  highlightedId: number
  showHints: boolean
}
