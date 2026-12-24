// =============================================================================
// Artifacts (stage 2) — shared types and fixed values.
//
// An artifact is one self-contained .jsx or .html file the agent writes, kept
// in its own folder under .cooperate/artifacts/ and listed in a registry. The
// viewer (panel type `artifact`) renders it in an isolated frame. Requirements
// §7.1 (data model), §7.2 (host API), §7.4 (frame channel), §7.5 (values).
// =============================================================================

import { BRAND } from './brand'
import { PROJECT_DIR } from './brandFolders'

export type ArtifactKind = 'jsx' | 'html'
export type ArtifactId = `art_${string}`

export const ARTIFACT_ID_PATTERN = /^art_[0-9a-f]{6}$/
export const ARTIFACT_FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const ARTIFACT_FILE: Record<ArtifactKind, string> = { jsx: 'artifact.jsx', html: 'artifact.html' }
/** Where scratch artifacts live, relative to the workspace root. */
export const ARTIFACTS_DIR = `${PROJECT_DIR}/artifacts`

export const ARTIFACT_DEFAULT_SIZE = { width: 720, height: 640 } as const
export const ARTIFACT_MIN_SIZE = { width: 360, height: 280 } as const
export const ARTIFACT_SCREENSHOT_DEFAULT_WIDTH = 720
/** The most text one copy from a frame may carry. */
export const ARTIFACT_COPY_LIMIT = 1024 * 1024
export { ARTIFACT_DATA_LIMIT_BYTES } from './artifactDataLimit'

export interface ArtifactSize { width: number; height: number }

/** One registry entry (`.cooperate/artifacts/registry.json`, keyed by id). */
export interface ArtifactRecord {
  label: string
  /** Workspace-relative folder. */
  path: string
  kind: ArtifactKind
  /** Actor id of the creator chat, or null for a CLI caller without a chat. */
  creatorChat: string | null
  createdAt: string
  /** Last change to the artifact file. Rename and keep never change it. */
  updatedAt: string
  /** Content hash of the ready version (REQ-005). */
  readyHash: string | null
  readyAt: string | null
  /** Requested size, or the size the user last gave the viewer (REQ-007). */
  size: ArtifactSize | null
}
export type ArtifactRegistry = Record<string, ArtifactRecord>

/** What `list` returns per artifact (REQ-012.3, REQ-018.3). */
export interface ArtifactSummary {
  id: string
  label: string
  folder: string
  file: string
  kind: ArtifactKind
  creatorChat: string | null
  createdAt: string
  updatedAt: string
  ready: boolean
  open: boolean
  /** Kept in the workspace: its folder is outside `.cooperate/artifacts/` (REQ-020). */
  kept: boolean
  missing?: true
}

/** What the viewer needs to render one artifact. `ready` is the ready
 *  version's text; null while the agent is still writing (no ready version). */
export interface ArtifactViewState {
  id: string
  label: string
  kind: ArtifactKind
  folder: string
  /** Absolute path of the artifact file (Open source). */
  filePath: string
  creatorChat: string | null
  /** Kept in the workspace (REQ-020): the menu reads Move… instead of Keep in workspace…. */
  kept: boolean
  size: ArtifactSize | null
  ready: { text: string; hash: string; at: string } | null
  /** A version was marked ready, but its saved copy is gone and the file has
   *  changed since: there is nothing the viewer may show (REQ-006.2, INV-03). */
  readyLost?: true
}
/** Not found: deleted (nothing else is known), or its folder is gone while the
 *  registry entry remains (`label` and `creatorChat` are then given, for the
 *  not-found viewer's Open its chat, REQ-006.4). */
export type ArtifactViewResult = { ok: true; artifact: ArtifactViewState }
  | { ok: false; code: 'not-found'; label?: string; creatorChat?: string | null }

/** Pushed to renderers when an artifact's registry entry or ready version
 *  changes. `removed` is set when the artifact was deleted (REQ-021). An empty
 *  `id` means all of the workspace's artifacts: it has just got its folder. */
export interface ArtifactChangedPayload { workspaceId: string; id: string; removed?: boolean }

// --- What only the user can do (IPC, never the host API) -----------------------

/** Why a user action was refused or failed. The UI shows its own sentence per code. */
export type ArtifactActionErrorCode =
  | 'not-found' | 'invalid-label'
  /** Keep / Move refusals (REQ-020.3). */
  | 'outside-workspace' | 'workspace-root' | 'inside-cate' | 'not-empty' | 'not-a-folder' | 'same-folder' | 'inside-itself'
  /** Keep / Move: the folder holds, or sits inside, another artifact's folder (deleting one would take the other). */
  | 'other-artifact'
  /** The move, delete or export itself failed. */
  | 'move-failed' | 'delete-failed' | 'export-failed'
  | 'bad-args'
export interface ArtifactActionFailure { ok: false; code: ArtifactActionErrorCode; message: string }
export type ArtifactActionResult<T = unknown> = ({ ok: true } & T) | ArtifactActionFailure
/** Export HTML: `canceled` when the user closed the save dialog (nothing written). */
export type ArtifactExportResult = { ok: true; path: string } | { ok: true; canceled: true } | ArtifactActionFailure

/** Send (REQ-029): why it did not go through. `write-failed`: `changes.json`
 *  could not be written; `no-chat` / `delivery-failed`: the brief did not reach
 *  the creator chat (the changes stay marked pending and the next Send carries them). */
export type ArtifactSendFailureCode = 'no-changes' | 'write-failed' | 'no-chat' | 'delivery-failed'
export type ArtifactSendResult = { ok: true; sentAt: string } | { ok: false; code: ArtifactSendFailureCode; message: string }

/** Asks a window to open (or focus) a viewer, beside its caller. */
export interface ArtifactOpenedPayload {
  workspaceId: string
  artifactId: string
  /** The caller's chat (or terminal) panel, when known. */
  panelId?: string
  /** The calling actor, to find its chat when the panel id is unknown. */
  actorId?: string
  /** Panel to place beside when there is no chat (a CLI terminal). */
  placementGroupId?: string
  size: ArtifactSize | null
}

export type ArtifactErrorCode = 'not-found' | 'invalid-label' | 'invalid-folder' | 'invalid-kind' | 'invalid-width'
  | 'invalid-height' | 'invalid-theme' | 'write-failed' | 'bad-args'
  | 'outside-workspace' | 'workspace-root' | 'inside-cate' | 'not-empty' | 'not-a-folder' | 'same-folder' | 'inside-itself' | 'other-artifact' | 'move-failed' | 'delete-failed'
export interface ArtifactFailure { ok: false; code: ArtifactErrorCode; message: string }

// --- Host operations (§7.2) --------------------------------------------------

export const ARTIFACT_OPERATIONS = ['create', 'open', 'show', 'list', 'rename', 'screenshot', 'changes'] as const
export type ArtifactOperation = typeof ARTIFACT_OPERATIONS[number]
export const ARTIFACT_HOST_NAMESPACE = 'cate.artifact'

export interface ArtifactOperationArgs {
  create: { label: string; folder?: string; kind?: ArtifactKind; width?: number; height?: number }
  open: { artifact: string }
  show: { artifact: string }
  list: Record<string, never>
  rename: { artifact: string; label: string }
  screenshot: { artifact: string; width?: number; theme?: string; out?: string }
  changes: { artifact: string }
}

export interface ArtifactScreenshotResult {
  ok: true
  path: string
  width: number
  height: number
  errors: Array<{ message: string; line?: number }>
  loadFailures: string[]
  outline: string
  /** Set when the outline is empty, so a model without images knows. */
  blank?: true
  timedOut: boolean
}

// --- Frame channel (§7.4) ----------------------------------------------------
// Viewer → frame and frame → viewer messages. Nothing else crosses (INV-01).

/** The shadcn CSS variable map the viewer pushes into the frame (§7.5). */
export type ArtifactThemeVars = Record<string, string>
export interface ArtifactFrameTheme { type: 'dark' | 'light'; vars: ArtifactThemeVars }

export type ViewerToFrame =
  | { type: 'theme'; theme: ArtifactFrameTheme }
  /** `data`: the data to start from instead of the file's data block — the
   *  user's unsent changes, when a viewer that went away comes back (REQ-030). */
  | { type: 'source'; kind: ArtifactKind; text: string; data?: unknown }
  | { type: 'data:reset' }
  | { type: 'content-size:measure'; requestId: string }
  /** The pointer was released over the viewer's own page. A press that began in
   *  the artifact and left it never sees its release; the frame ends it. */
  | { type: 'pointer:released' }

export type ArtifactFrameErrorKind = 'compile' | 'module' | 'render' | 'data' | 'load' | 'runtime'
export type FrameToViewer =
  | { type: 'ready' }
  | ({ type: 'content-size'; requestId: string } & import('./panelOverflow').PanelFitMeasurement)
  /** `blank`: the error left nothing on screen after the artifact had rendered
   *  (a later render error), so the viewer shows the broken state (REQ-006.5). */
  | { type: 'error'; kind: ArtifactFrameErrorKind; message: string; line?: number; module?: string; blank?: true }
  /** The current data. `initial` marks the data block of a version that has just
   *  rendered: the baseline changes are measured against (REQ-028). */
  | { type: 'data'; value: unknown; initial?: true }
  | { type: 'link'; url: string }
  /** The user copied this text inside the frame (REQ-002.7). */
  | { type: 'copy'; text: string }

/** IPC channel name used between the frame preload and its host (webview
 *  `send` / `sendToHost`). The frame is served from this scheme. */
export const ARTIFACT_FRAME_CHANNEL = 'artifact-frame'
export const ARTIFACT_FRAME_SCHEME = BRAND.pinned.artifactScheme
export const ARTIFACT_FRAME_HOST = 'frame'
// The frame's own script does not import this module (it reads
// artifactDataLimit.ts), so an exported artifact carries nothing of the app's
// addresses (REQ-023.2).
export const ARTIFACT_FRAME_URL = `${BRAND.pinned.artifactScheme}://frame/index.html`
/** The only session artifact frames run in; the scheme is served nowhere else. */
export const ARTIFACT_FRAME_PARTITION = `${BRAND.pinned.artifactScheme}-frame`

export function isArtifactFrameUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === `${ARTIFACT_FRAME_SCHEME}:` && parsed.host === ARTIFACT_FRAME_HOST
  } catch { return false }
}

/** Every FrameToViewer message is checked before the viewer acts on it. */
export function parseFrameMessage(value: unknown): FrameToViewer | null {
  if (!value || typeof value !== 'object') return null
  const message = value as Record<string, unknown>
  switch (message.type) {
    case 'ready': return { type: 'ready' }
    case 'data': return { type: 'data', value: message.value, ...(message.initial === true ? { initial: true as const } : {}) }
    case 'copy': return typeof message.text === 'string' && message.text.length > 0 && message.text.length <= ARTIFACT_COPY_LIMIT ? { type: 'copy', text: message.text } : null
    case 'link': return typeof message.url === 'string' && /^https?:\/\//i.test(message.url) ? { type: 'link', url: message.url } : null
    case 'error': {
      if (typeof message.message !== 'string') return null
      const kinds: ArtifactFrameErrorKind[] = ['compile', 'module', 'render', 'data', 'load', 'runtime']
      const kind = kinds.includes(message.kind as ArtifactFrameErrorKind) ? message.kind as ArtifactFrameErrorKind : 'runtime'
      return { type: 'error', kind, message: message.message.slice(0, 20_000),
        ...(typeof message.line === 'number' && Number.isFinite(message.line) ? { line: message.line } : {}),
        ...(typeof message.module === 'string' ? { module: message.module } : {}),
        ...(message.blank === true ? { blank: true as const } : {}) }
    }
    default: return null
  }
}

// --- Labels and folders -------------------------------------------------------

export function slugifyLabel(label: string): string {
  const slug = label.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '')
  return slug || 'artifact'
}

export function clampArtifactSize(size: ArtifactSize): ArtifactSize {
  return {
    width: Math.max(ARTIFACT_MIN_SIZE.width, Math.round(size.width)),
    height: Math.max(ARTIFACT_MIN_SIZE.height, Math.round(size.height)),
  }
}
