// PPTX Presentations REQ-013 / REQ-014: which files are decks, shared by main and renderer.

import { BRAND } from './brand'

export const PRESENTATION_EXTENSIONS = ['pptx', 'potx', 'ppt'] as const

/** True for .pptx, .potx and .ppt, any case (the path may be a runtime locator's path). */
export function isPresentationPath(path: string): boolean {
  const clean = path.split(/[?#]/, 1)[0] ?? ''
  const dot = clean.lastIndexOf('.')
  if (dot < 0 || clean.lastIndexOf('/') > dot) return false
  return (PRESENTATION_EXTENSIONS as readonly string[]).includes(clean.slice(dot + 1).toLowerCase())
}

/** What the agent and CLI get when they try to open a deck (REQ-014). */
export const PPTX_USE_PDF_MESSAGE = `open a deck by saving it as a PDF with pptx_pdf (${BRAND.pinned.cliCommand} pptx pdf)`
