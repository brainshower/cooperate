import { englishT } from '../../../shared/i18n'
// PPTX Presentations: what the deck worker does for each request (REQ-005–REQ-008).
// Pure functions over bytes, so they can be tested without a worker.
import { unzipSync } from 'fflate'
import { PptxTs } from 'pptx-ts'
import { Presentation } from 'pptx-ts/read'
import { importDeck, renderDeck } from 'pptx-html'
import { PptxError, libraryCode } from '../pptxErrors'
import { buildOutline, type DeckOutline } from './deckOutline'
import { changedSlides, packageChanged } from './changedSlides'
import { validateDeck, type DeckWarning } from './validateDeck'
import { runScript } from './scriptRunner'
import { inlineAssets, scopeSlideIds } from './slideHtml'

export const RUN_REMINDER = 'Resolve warnings, then render the changed slides with pptx_render and check them (overflowing text, overlaps, empty placeholders) before telling the user the deck is done.'

export async function loadDeck(bytes: Uint8Array): Promise<Presentation> {
  try {
    return await Presentation.load(bytes)
  } catch (error) {
    const code = libraryCode(error)
    throw new PptxError('pptx/not-a-deck', englishT('officeFiles:scriptedDeck.unreadableDeck', { detail: String(code ? ` (pptx-ts code ${code})` : '') }))
  }
}

export async function outlineOp(deckBytes: Uint8Array, deckPath: string, cursor?: string): Promise<DeckOutline> {
  return buildOutline(await loadDeck(deckBytes), deckPath, cursor)
}

export const PRESENTATION_MAIN = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
export const TEMPLATE_MAIN = 'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml'

interface ContentTypeSnapshot { fields: Map<string, string>; mainDeclared: string | undefined }

function snapshotContentTypes(deck: Presentation): ContentTypeSnapshot {
  const fields = new Map<string, string>()
  for (const part of deck.opc.parts.values()) fields.set(part.partName, part.contentType)
  return { fields, mainDeclared: deck.opc.contentTypes.contentTypeFor(deck.presentationPart.partName) }
}

/**
 * Makes the saved package's content types what a .pptx needs (pptx_run writes only .pptx).
 * - A part whose `contentType` the script assigned keeps it: the field alone doesn't reach
 *   [Content_Types].xml, so without this the change was silently dropped.
 * - A main part still typed as a template (a .potx loaded with keepSlides, or a .pptx some
 *   earlier tool left that way) becomes a presentation, unless the script set it: PowerPoint
 *   refuses a .pptx whose main part says template ("can't read"), with no repair offer.
 * - Anything else on the main part is refused before the file is written.
 */
function settleContentTypes(deck: Presentation, before: ContentTypeSnapshot): void {
  const types = deck.opc.contentTypes
  let scriptSetMain = types.contentTypeFor(deck.presentationPart.partName) !== before.mainDeclared
  for (const part of deck.opc.parts.values()) {
    // Only a field the script changed; parts it added are registered by addPart already.
    const was = before.fields.get(part.partName)
    if (was === undefined || part.contentType === was) continue
    types.ensureRegistered(part.partName, part.contentType)
    if (part === deck.presentationPart) scriptSetMain = true
  }
  const main = deck.presentationPart
  if (!scriptSetMain && types.contentTypeFor(main.partName) === TEMPLATE_MAIN) types.ensureRegistered(main.partName, PRESENTATION_MAIN)
  const declared = types.contentTypeFor(main.partName)
  if (declared !== PRESENTATION_MAIN) {
    throw new PptxError('pptx/main-type-mismatch', englishT('officeFiles:scriptedDeck.invalidMainPart', { part: String(main.partName), expected: String(PRESENTATION_MAIN), actual: String(declared ?? 'untyped') }))
  }
}

export interface RunRequest {
  deckBytes: Uint8Array | null
  fromBytes: Uint8Array | null
  keepSlides: boolean
  strict?: boolean
  script: string
  readImage: (path: string) => Promise<Uint8Array>
  timeoutMs?: number
  /** A promise the script started but didn't await that rejected (the worker watches unhandledRejection). */
  floatingRejection?: () => unknown
}

export interface RunResult {
  bytes: Uint8Array | null
  created: boolean
  slideCount: number
  changedSlides: number[]
  removedSlides: number
  warnings: DeckWarning[]
  valid: boolean
  refusal?: { code: 'pptx/invalid-output'; message: string }
  log: string[]
  returned?: unknown
  reminder: string
}

async function blankDeck(): Promise<Presentation> {
  const generator = new PptxTs()
  try {
    return await Presentation.load(await generator.toBytes())
  } catch {
    // REQ-006 note: a library that refuses an empty deck gets one slide, removed again.
    const withSlide = new PptxTs()
    withSlide.addSlide()
    const deck = await Presentation.load(await withSlide.toBytes())
    deck.removeSlide(0)
    return deck
  }
}

async function startingDeck(request: RunRequest): Promise<{ deck: Presentation; created: boolean; before: Uint8Array | null }> {
  if (request.deckBytes) return { deck: await loadDeck(request.deckBytes), created: false, before: request.deckBytes }
  if (request.fromBytes) {
    try {
      const deck = request.keepSlides ? await Presentation.load(request.fromBytes) : await Presentation.fromTemplate(request.fromBytes)
      return { deck, created: true, before: null }
    } catch (error) {
      const code = libraryCode(error)
      throw new PptxError('pptx/not-a-deck', englishT('officeFiles:scriptedDeck.unreadableTemplate', { detail: String(code ? ` (pptx-ts code ${code})` : '') }))
    }
  }
  return { deck: await blankDeck(), created: true, before: null }
}

export async function runOp(request: RunRequest): Promise<RunResult> {
  const { deck, created, before } = await startingDeck(request)
  const contentTypesBefore = snapshotContentTypes(deck)
  const outcome = await runScript(request.script, { deck, PptxTs, Presentation, readImage: request.readImage }, { timeoutMs: request.timeoutMs })
  if (request.floatingRejection) {
    // Let any promise the script started but didn't await settle before saving.
    await new Promise(resolve => setTimeout(resolve, 0))
    const floating = request.floatingRejection()
    if (floating !== undefined) {
      const code = libraryCode(floating)
      const message = floating instanceof Error ? floating.message : String(floating)
      throw new PptxError('pptx/script-error', englishT('officeFiles:scriptedDeck.unawaitedAction', { detail: String(message), error: String(code ? ` (pptx-ts code ${code})` : '') }))
    }
  }
  settleContentTypes(deck, contentTypesBefore)
  let saved: Uint8Array
  try {
    saved = await deck.save()
  } catch (error) {
    const code = libraryCode(error)
    throw new PptxError('pptx/script-error', englishT('officeFiles:scriptedDeck.saveFailed', { detail: String(error instanceof Error ? error.message : String(error)), suggestion: String(code ? ` (pptx-ts code ${code})` : '') }))
  }
  const originalFiles = before ? unzipSync(before) : null
  const savedFiles = unzipSync(saved)
  const diff = changedSlides(originalFiles, savedFiles)
  const validation = validateDeck(savedFiles, originalFiles ?? undefined)
  const refused = request.strict !== false && !validation.valid
  // Unchanged only when no part at all changed: an edit to notes, a layout, a
  // master or the theme changes no slide part but must still be written.
  const unchanged = !created && !!originalFiles && !packageChanged(originalFiles, savedFiles)
  return {
    bytes: unchanged || refused ? null : saved,
    valid: validation.valid,
    ...(refused ? { refusal: { code: 'pptx/invalid-output', message: englishT('officeFiles:scriptedDeck.invalidCandidate') } } : {}),
    created,
    slideCount: validation.slideCount,
    ...diff,
    warnings: [...outcome.warnings, ...validation.warnings],
    log: outcome.log,
    ...(outcome.returned !== undefined ? { returned: outcome.returned } : {}),
    reminder: RUN_REMINDER,
  }
}

export interface DeckHtml {
  html: string
  slideCount: number
  hidden: boolean[]
  slideSize: { widthIn: number; heightIn: number }
  warnings: DeckWarning[]
}

export async function htmlOp(deckBytes: Uint8Array): Promise<DeckHtml> {
  const deck = await loadDeck(deckBytes)
  const size = deck.slideSize
  let rendered: { html: string; warnings: string[] }
  try {
    const { render, assets } = await importDeck(deckBytes)
    rendered = await renderDeck(render, { bytes: (name: string) => assets.bytesFor({ $asset: name }) })
  } catch (error) {
    throw new PptxError('pptx/render-failed', error instanceof Error ? error.message : String(error))
  }
  return {
    html: scopeSlideIds(inlineAssets(rendered.html)),
    slideCount: deck.slides.length,
    hidden: deck.slides.map(slide => slide.hidden),
    slideSize: { widthIn: size?.widthIn ?? 13.333, heightIn: size?.heightIn ?? 7.5 },
    warnings: [...rendered.warnings, ...validateDeck(unzipSync(deckBytes)).warnings],
  }
}
