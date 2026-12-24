import { englishT } from '../../shared/i18n'
// =============================================================================
// clipboard — the copy action's clipboard write (REQ-033).
//
// The reference lives on the clipboard, not in Cate: one `clipboard.write`
// call with the plain-text token and the HTML flavor carrying the same token
// with the full payload embedded (§7.4). Nothing here holds the envelope
// after the write (INV-01); the held last capture is `lastCapture.ts`'s
// business, fed by the same capture record over CONTEXT_CAPTURED.
// =============================================================================

import { clipboard as electronClipboard, nativeImage, type NativeImage } from 'electron'
import { buildContextHtml, buildContextToken, type ContextEnvelope } from '../../shared/contextCapture'

export interface ContextClipboard {
  write(data: { text: string; html: string; image?: NativeImage }): void
}

/** The attribute that carries a saved frame's path in the clipboard HTML, so
 *  a paste can keep it with the image (Video Support REQ-028 AC1). */
export const FRAME_PATH_ATTRIBUTE = 'data-cate-frame-path'

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export type ContextCopyResult = { ok: true; text: string } | { ok: false; error: string }

/** Write the two flavors in one call; a throwing write is reported, never
 *  thrown, so the notice can show the failure state (REQ-034 AC5). */
/**
 * Video Support REQ-027 AC3: the capture button's one write — the frame as an
 * image, plus the moment context as text and HTML. The HTML also names the
 * saved PNG (when it was saved) so a paste keeps the path.
 */
export function writeContextReferenceWithImage(
  envelope: ContextEnvelope,
  png: Uint8Array,
  framePath: string | null,
  clipboard: ContextClipboard = electronClipboard,
  makeImage: (png: Buffer) => NativeImage = (bytes) => nativeImage.createFromBuffer(bytes),
): ContextCopyResult {
  const text = buildContextToken(envelope)
  try {
    const image = makeImage(Buffer.from(png))
    if (image.isEmpty()) return { ok: false, error: englishT('context:captureClipboard.notImage') }
    const frame = framePath ? `<span ${FRAME_PATH_ATTRIBUTE}="${escapeAttribute(framePath)}"></span>` : ''
    clipboard.write({ text, html: `${buildContextHtml(envelope)}${frame}`, image })
    return { ok: true, text }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function writeContextReference(envelope: ContextEnvelope, clipboard: ContextClipboard = electronClipboard): ContextCopyResult {
  const text = buildContextToken(envelope)
  try {
    clipboard.write({ text, html: buildContextHtml(envelope) })
    return { ok: true, text }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
