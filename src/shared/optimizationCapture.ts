export interface OptimizationCaptureSettings {
  enabled: boolean
  folder: string | null
  retentionDays: number
  sizeCapBytes: number
}

export const DEFAULT_OPTIMIZATION_CAPTURE: OptimizationCaptureSettings = {
  enabled: false,
  folder: null,
  retentionDays: 30,
  sizeCapBytes: 5_000_000_000
}

export function normalizeOptimizationCapture(value: unknown): OptimizationCaptureSettings {
  const input = value && typeof value === 'object' ? value as Partial<OptimizationCaptureSettings> : {}
  const positive = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : fallback
  return {
    enabled: input.enabled === true,
    folder: typeof input.folder === 'string' && input.folder.length ? input.folder : null,
    retentionDays: positive(input.retentionDays, DEFAULT_OPTIMIZATION_CAPTURE.retentionDays),
    sizeCapBytes: positive(input.sizeCapBytes, DEFAULT_OPTIMIZATION_CAPTURE.sizeCapBytes)
  }
}

export type OptimizationCaptureStatus = 'off' | 'recording' | 'paused'

export type CaptureFolderNote =
  | { kind: 'in-workspace'; workspace: string }
  | { kind: 'git-remote' }
  | { kind: 'cloud-sync'; provider: string }

export interface CaptureStatisticsData {
  at: string
  days: Array<{ day: string; bytes: number; events: number }>
  bytes: number
  events: number
  sessions: number
  workspaces: number
  flags: number
  lastFlagTs: string | null
  toolCalls: number
  toolErrors: number
  bashCalls: number
  bashFailed: number
  appCrashes: number
  panelCrashes: number
}

export interface CaptureOverview {
  settings: OptimizationCaptureSettings
  status: OptimizationCaptureStatus
  notes: CaptureFolderNote[]
  collected: CaptureStatisticsData | null
  lastCleanup: { at: string; days: number; bytes: number } | null
}

export type CaptureFolderResult = 'cancelled' | 'unwritable' | 'selected'

export type PanelLoadReport =
  | { kind: 'guest-attached'; webContentsId: number }
  | { kind: 'load-ok'; ms: number; reload: boolean }
  | { kind: 'load-fail'; code: string; firstLoad: boolean }
  | { kind: 'render-error'; message: string }

export const CAPTURE_SERVER_METHODS = ['get', 'set', 'checkFolder', 'statistics', 'clear'] as const
export type CaptureServerMethod = typeof CAPTURE_SERVER_METHODS[number]

export type ChatReport =
  | { kind: 'missing'; reason: 'entry-missing' | 'chat-deleted' }
  | { kind: 'delete'; ids: string[] }

export function isChatReport(value: unknown): value is ChatReport {
  if (!value || typeof value !== 'object' || !('kind' in value)) return false
  if (value.kind === 'missing') return 'reason' in value && (value.reason === 'entry-missing' || value.reason === 'chat-deleted')
  return value.kind === 'delete' && 'ids' in value && Array.isArray(value.ids) && value.ids.length > 0 &&
    value.ids.every(id => typeof id === 'string' && /^[\w.-]{1,128}$/.test(id))
}
