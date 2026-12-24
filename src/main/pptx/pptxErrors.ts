// PPTX Presentations: the error codes every cate.pptx.* method returns
// (Requirements §7.5). Shared by the worker and main, so it imports nothing.

export type PptxErrorCode =
  | 'pptx/bad-arguments'
  | 'pptx/not-found'
  | 'pptx/outside-workspace'
  | 'pptx/unsupported-format'
  | 'pptx/not-pptx'
  | 'pptx/not-a-deck'
  | 'pptx/exists'
  | 'pptx/changed-on-disk'
  | 'pptx/open-in-powerpoint'
  | 'pptx/write-failed'
  | 'pptx/script-syntax'
  | 'pptx/script-import'
  | 'pptx/script-shape'
  | 'pptx/script-error'
  | 'pptx/timeout'
  | 'pptx/worker-failed'
  | 'pptx/slide-range'
  | 'pptx/render-failed'
  | 'pptx/not-a-deck-pdf'
  | 'pptx/pdf-replaced'
  | 'pptx/use-pdf'
  | 'pptx/main-type-mismatch'
  | 'pptx/invalid-output'

export class PptxError extends Error {
  constructor(readonly code: PptxErrorCode, message: string) {
    super(message)
    this.name = 'PptxError'
  }
}

/** A plain `{ code, message }` for anything thrown, keeping a PptxError's code. */
export function toPptxFailure(error: unknown, fallback: PptxErrorCode): { code: PptxErrorCode; message: string } {
  if (error instanceof PptxError) return { code: error.code, message: error.message }
  if (error && typeof error === 'object' && 'code' in error && 'message' in error
    && typeof (error as { code: unknown }).code === 'string' && String((error as { code: string }).code).startsWith('pptx/')) {
    return { code: (error as { code: PptxErrorCode }).code, message: String((error as { message: unknown }).message) }
  }
  return { code: fallback, message: error instanceof Error ? error.message : String(error) }
}

/** The pptx-ts error code on a library error (`layout/not-found`), if any. */
export function libraryCode(error: unknown): string | undefined {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  return typeof code === 'string' && !code.startsWith('pptx/') ? code : undefined
}
