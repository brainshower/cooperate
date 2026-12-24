// =============================================================================
// Artifact host operations (`cate.artifact.*`, Requirements §7.2). Pure over a
// store and injected effects, so the opening rules (REQ-010) and argument
// checks are testable without windows. artifactService.ts wires the effects.
// =============================================================================

import path from 'path'
import {
  ARTIFACT_MIN_SIZE, ARTIFACT_OPERATIONS, ARTIFACT_SCREENSHOT_DEFAULT_WIDTH, clampArtifactSize,
  type ArtifactFailure, type ArtifactFrameTheme, type ArtifactKind, type ArtifactOperation, type ArtifactScreenshotResult, type ArtifactSize,
} from '../../shared/artifacts'
import { ArtifactError, type ArtifactStore } from './artifactStore'
import { readArtifactChanges } from './artifactRelease'

export interface ArtifactCaller {
  /** The calling actor. */
  actorId: string | null
  /** True when the caller is a chat (the built-in agent); its actor becomes the creator chat. */
  chat: boolean
}

export interface ArtifactOpsDeps {
  isOpen(id: string): boolean
  /** Ask the caller's window to open or focus a viewer beside the caller. */
  openViewer(id: string, size: ArtifactSize | null): void
  /** The frame theme for a screenshot `--theme` value (undefined = active), or null when unknown. */
  frameTheme(value: string | undefined): ArtifactFrameTheme | null
  screenshot(input: { kind: ArtifactKind; text: string; width: number; theme: ArtifactFrameTheme; outPath: string }):
    Promise<Omit<ArtifactScreenshotResult, 'ok'>>
  /** Where a screenshot goes when the caller gives no `out`. */
  screenshotPath(id: string): string
  /** The caller worked with this artifact this turn (end-of-turn fallback). */
  touched?(id: string): void
}

export const SCREENSHOT_WIDTH_RANGE = { min: 200, max: 2400 } as const

const failure = (code: ArtifactFailure['code'], message: string): ArtifactFailure => ({ ok: false, code, message })
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

/** REQ-007.2 + failure modes: a requested size is clamped; an invalid one is
 *  ignored with a warning returned to the agent. */
export function requestedSize(args: Record<string, unknown>): { size: ArtifactSize | null; warnings: string[] } {
  const { width, height } = args
  if (width === undefined && height === undefined) return { size: null, warnings: [] }
  const valid = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0
  if (!valid(width) || !valid(height)) {
    return { size: null, warnings: ['Ignored the requested size: give width and height as positive numbers. The default size is used.'] }
  }
  const w = width as number, h = height as number
  const clamped = clampArtifactSize({ width: w, height: h })
  const warnings = clamped.width !== Math.round(w) || clamped.height !== Math.round(h)
    ? [`Clamped the size to ${clamped.width} × ${clamped.height} (min ${ARTIFACT_MIN_SIZE.width} × ${ARTIFACT_MIN_SIZE.height}).`]
    : []
  return { size: clamped, warnings }
}

export async function runArtifactOperation(store: ArtifactStore, caller: ArtifactCaller, operation: string, rawArgs: unknown, deps: ArtifactOpsDeps): Promise<Record<string, unknown> | ArtifactFailure> {
  if (!(ARTIFACT_OPERATIONS as readonly string[]).includes(operation)) return failure('bad-args', `Unknown artifact operation: ${operation}`)
  const args = object(rawArgs)
  try {
    switch (operation as ArtifactOperation) {
      case 'create': {
        const { size, warnings } = requestedSize(args)
        const kind = args.kind === undefined ? undefined : args.kind
        if (kind !== undefined && kind !== 'jsx' && kind !== 'html') return failure('invalid-kind', 'kind is jsx or html')
        const { id, record } = await store.create({
          label: typeof args.label === 'string' ? args.label : '',
          ...(args.folder !== undefined ? { folder: args.folder as string } : {}),
          ...(kind ? { kind } : {}), size, creatorChat: caller.chat ? caller.actorId : null,
        })
        deps.touched?.(id)
        const summary = store.summary(id, false)
        return { ok: true, id, label: record.label, folder: summary.folder, file: summary.file, ...(warnings.length ? { warnings } : {}) }
      }
      case 'open': {
        const id = store.resolve(String(args.artifact ?? ''))
        if (store.isMissing(id)) return failure('not-found', 'The artifact’s folder is missing')
        // `open` always marks the current file ready (REQ-005, REQ-010.2, .4), so a
        // reopened viewer shows the agent's latest version at once, not at the end
        // of its turn. Nothing is written when the file is already the ready version.
        await store.markReadyIfChanged(id)
        deps.touched?.(id)
        deps.openViewer(id, store.get(id).size)
        // The label travels with the result so a card in an old chat can still name an
        // artifact that has since been deleted (REQ-016.5).
        return { ok: true, id, label: store.get(id).label, opened: true }
      }
      case 'show': {
        const id = store.resolve(String(args.artifact ?? ''))
        const record = await store.markReady(id)
        deps.touched?.(id)
        return { ok: true, id, label: record.label, readyAt: record.readyAt }
      }
      case 'list':
        return { ok: true, artifacts: store.ids().map(id => store.summary(id, deps.isOpen(id))) }
      case 'rename': {
        const id = store.resolve(String(args.artifact ?? ''))
        const record = await store.rename(id, typeof args.label === 'string' ? args.label : '')
        return { ok: true, id, label: record.label }
      }
      case 'screenshot': {
        const id = store.resolve(String(args.artifact ?? ''))
        const width = args.width === undefined ? ARTIFACT_SCREENSHOT_DEFAULT_WIDTH : args.width
        if (typeof width !== 'number' || !Number.isInteger(width) || width < SCREENSHOT_WIDTH_RANGE.min || width > SCREENSHOT_WIDTH_RANGE.max)
          return failure('invalid-width', `width must be a whole number from ${SCREENSHOT_WIDTH_RANGE.min} to ${SCREENSHOT_WIDTH_RANGE.max}`)
        if (args.theme !== undefined && typeof args.theme !== 'string') return failure('invalid-theme', 'theme is light, dark or a theme id')
        const theme = deps.frameTheme(args.theme as string | undefined)
        if (!theme) return failure('invalid-theme', `Unknown theme: ${String(args.theme)}. Use light, dark or a theme id.`)
        const outPath = typeof args.out === 'string' && args.out.trim()
          ? path.resolve(store.workspacePath, args.out.trim()) : deps.screenshotPath(id)
        // REQ-013.7: the latest file, so the agent can check before show.
        const text = await store.currentText(id)
        deps.touched?.(id)
        const result = await deps.screenshot({ kind: store.get(id).kind, text, width, theme, outPath })
        return { ok: true, ...result }
      }
      case 'changes': {
        const id = store.resolve(String(args.artifact ?? ''))
        // What the user last sent (REQ-029.5): { sentAt, note, baseline, delta }, or null when nothing was.
        return { ok: true, changes: await readArtifactChanges(path.dirname(store.filePath(id))) }
      }
    }
  } catch (error) {
    if (error instanceof ArtifactError) return failure(error.code, error.message)
    throw error
  }
  return failure('bad-args', `Unknown artifact operation: ${operation}`)
}
