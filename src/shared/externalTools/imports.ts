import type { ToolHealth, ToolKind } from './types'

export const IMPORT_SOURCES = ['claude-desktop', 'claude-code', 'cursor', 'codex'] as const
export type ImportSource = typeof IMPORT_SOURCES[number]

export interface ImportChoice {
  id: string
  name: string
  kind: ToolKind
  connection: string
  status: 'key-found' | 'needs-key' | 'no-sign-in' | 'needs-sign-in' | 'duplicate'
}

export interface ImportGroup {
  source: ImportSource
  errorFile?: string
  tools: ImportChoice[]
}

export interface ImportScan {
  id: string
  groups: ImportGroup[]
}

export interface ImportedTool {
  id: string
  name: string
  health: ToolHealth
}

export const importSourceLabel = {
  'claude-desktop': 'externalTools:import.claudeDesktop',
  'claude-code': 'externalTools:import.claudeCode',
  cursor: 'externalTools:import.cursor',
  codex: 'externalTools:import.codex',
} as const satisfies Record<ImportSource, string>
