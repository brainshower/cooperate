export interface WorkspaceFinding {
  kind: 'chat' | 'worktree' | 'file' | 'board' | 'map' | 'artifact' | 'skill' | 'source' | 'directory'
  path: string
  title: string
  panel?: string
  reason: 'missing' | 'ambiguous' | 'inaccessible' | 'invalid' | 'pending'
}
export interface WorkspaceReport {
  root: string
  name: string
  findings: WorkspaceFinding[]
  repairs: WorkspaceFinding['kind'][]
  notify: boolean
  fingerprints: string[]
}
