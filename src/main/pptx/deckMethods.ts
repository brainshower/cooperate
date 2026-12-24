import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-004–REQ-010: the cate.pptx.* methods, run in main.
// Main reads and writes every file through the workspace runtime; the deck
// worker does the pptx-ts / pptx-html work; the render window draws slides.
import nodePath from 'node:path'
import { PptxError, toPptxFailure, type PptxErrorCode } from './pptxErrors'
import { freeName, sha256, writeGuarded, type DeckFiles } from './deckWrite'
import { runInWorker, type WorkerFactory } from './deckWorkerClient'
import { printSlides, renderSlides, electronRenderDeps, type RenderDeps } from './slideRender'
import { readRecords, upsertRecord, dropRecord, withRecords, type PdfRecord } from './pdfRecords'
import type { DeckOutline } from './worker/deckOutline'
import type { DeckHtml } from './worker/deckOps'
import { PROJECT_DIR } from '../../shared/brandFolders'

export const MAX_RENDER_SLIDES = 10

/** A workspace's files, as host paths on its runtime. */
export interface DeckEnv {
  root: string
  files: DeckFiles
  /** The panel / locator form of a host path (remote paths carry their runtime). */
  toLocator(path: string): string
  /** A host path from a caller's absolute path or locator, or null if it names another runtime. */
  fromLocator(path: string): string | null
}

export interface DeckMethodDeps {
  env: DeckEnv
  /** The calling agent's chat id (for .cooperate/slides/<chat>/), or null for the CLI. */
  chatId(): Promise<string | null>
  /** Dispatch another app method (cate.document.reload, cate.editor.openFile). */
  invoke(method: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  createWorker?: WorkerFactory
  render?: RenderDeps
  timeoutMs?: number
  /** The agent's own extension reads rendered PNGs by their runtime path; nobody else gets it (§7.2). */
  withRuntimePaths?: boolean
}

export type MethodResult = Record<string, unknown> | { ok: false; code: PptxErrorCode; message: string }

function fail(code: PptxErrorCode, message: string): never {
  throw new PptxError(code, message)
}

function insideRoot(root: string, child: string): boolean {
  const relative = nodePath.relative(root, child)
  return relative === '' || (!relative.startsWith('..') && !nodePath.isAbsolute(relative))
}

/** A workspace path from an argument: relative to the root, or absolute inside it (INV-03). */
export function resolvePath(env: DeckEnv, raw: unknown, name: string): string {
  if (typeof raw !== 'string' || !raw.trim()) fail('pptx/bad-arguments', englishT('officeFiles:deckMethods.argumentRequired', { field: String(name) }))
  const value = raw.trim()
  const host = nodePath.isAbsolute(value) || value.includes('://') ? env.fromLocator(value) : nodePath.join(env.root, value)
  if (!host || !insideRoot(env.root, nodePath.resolve(host))) fail('pptx/outside-workspace', englishT('officeFiles:deckMethods.outsideWorkspace', { file: String(value) }))
  return nodePath.resolve(host)
}

export function relativePath(env: DeckEnv, path: string): string {
  return nodePath.relative(env.root, path).split(nodePath.sep).join('/')
}

const DECK_EXT = /\.(pptx|potx)$/i

async function readExisting(env: DeckEnv, path: string): Promise<Uint8Array> {
  if (!await env.files.exists(path)) fail('pptx/not-found', englishT('officeFiles:deckMethods.missingFile', { file: String(relativePath(env, path)) }))
  return env.files.readBinary(path)
}

function readImageFor(env: DeckEnv) {
  return async (raw: string): Promise<Uint8Array> => readExisting(env, resolvePath(env, raw, 'readImage path'))
}

function worker(deps: DeckMethodDeps) {
  return { readImage: readImageFor(deps.env), createWorker: deps.createWorker, timeoutMs: deps.timeoutMs }
}

// --- outline (REQ-005, REQ-010 AC on PDFs) ------------------------------------

async function outline(deps: DeckMethodDeps, args: Record<string, unknown>): Promise<DeckOutline> {
  const { env } = deps
  const path = resolvePath(env, args.path, 'path')
  const cursor = typeof args.cursor === 'string' ? args.cursor : undefined
  if (/\.pdf$/i.test(path)) {
    const rel = relativePath(env, path)
    const record = (await withRecords(env.root, () => readRecords(env.files, env.root))).find(r => r.pdfPath === rel)
    if (!record) fail('pptx/not-a-deck-pdf', englishT('officeFiles:deckMethods.pdfWithoutDeck', { file: String(rel) }))
    const deckPath = nodePath.join(env.root, record.deckPath)
    const result = await runInWorker({ op: 'outline', deckBytes: await readExisting(env, deckPath), deckPath: record.deckPath, cursor }, worker(deps))
    return { ...result, pdf: { path: rel, pages: record.pages } }
  }
  if (!DECK_EXT.test(path)) fail('pptx/unsupported-format', englishT('officeFiles:deckMethods.invalidDeckExtension', { file: String(relativePath(env, path)) }))
  return runInWorker({ op: 'outline', deckBytes: await readExisting(env, path), deckPath: relativePath(env, path), cursor }, worker(deps))
}

// --- run (REQ-006, REQ-007, REQ-010 refresh) ----------------------------------

async function run(deps: DeckMethodDeps, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { env } = deps
  const path = resolvePath(env, args.path, 'path')
  if (!/\.pptx$/i.test(path)) fail('pptx/not-pptx', englishT('officeFiles:deckMethods.newDeckExtension'))
  if (typeof args.script !== 'string' || !args.script.trim()) fail('pptx/bad-arguments', englishT('officeFiles:deckMethods.scriptRequired'))
  if (args.strict !== undefined && typeof args.strict !== 'boolean') fail('pptx/bad-arguments', englishT('officeFiles:deckMethods.strictBoolean'))
  const keepSlides = args.keepSlides === true
  const exists = await env.files.exists(path)
  let fromBytes: Uint8Array | null = null
  let fromPath: string | null = null
  if (args.from !== undefined) {
    fromPath = resolvePath(env, args.from, 'from')
    if (!DECK_EXT.test(fromPath)) fail('pptx/unsupported-format', englishT('officeFiles:deckMethods.invalidDeckExtension', { file: String(relativePath(env, fromPath)) }))
    if (exists) fail('pptx/exists', englishT('officeFiles:deckMethods.startingFileAlreadyExists', { file: String(relativePath(env, path)) }))
    fromBytes = await readExisting(env, fromPath)
  }
  const deckBytes = exists ? await env.files.readBinary(path) : null
  const expectedHash = deckBytes ? sha256(deckBytes) : undefined
  const result = await runInWorker({ op: 'run', deckBytes, fromBytes, keepSlides, strict: args.strict !== false, script: args.script }, worker(deps))
  if (result.bytes) await writeGuarded(env.files, path, result.bytes, { deck: true, ...(deckBytes ? { expectedHash } : { mustNotExist: true }) })
  const rel = relativePath(env, path)
  const pdfs = result.bytes ? await refreshPdfs(deps, rel) : []
  const { bytes: _bytes, refusal, ...rest } = result
  return { ...(refusal ? { ok: false, ...refusal } : {}), deck: rel, wrote: !!result.bytes, ...rest, ...(fromPath ? { from: relativePath(env, fromPath) } : {}), pdfs }
}

// --- render (REQ-008) ------------------------------------------------------------

function slideList(raw: unknown, count: number, max: number): number[] {
  if (!Array.isArray(raw) || raw.length === 0) fail('pptx/slide-range', englishT('officeFiles:deckMethods.slidesRequired'))
  if (raw.length > max) fail('pptx/slide-range', englishT('officeFiles:deckMethods.slideLimit', { limit: String(max), countValue: String(raw.length) }))
  const bad = raw.filter(n => !Number.isInteger(n) || n < 1 || n > count)
  if (bad.length) fail('pptx/slide-range', englishT('officeFiles:deckMethods.slideMissing', { slide: String(bad.join(', ')), countValue: String(count) }))
  if (new Set(raw).size !== raw.length) fail('pptx/slide-range', englishT('officeFiles:deckMethods.duplicateSlide'))
  return raw as number[]
}

async function deckHtml(deps: DeckMethodDeps, path: string): Promise<DeckHtml> {
  return runInWorker({ op: 'html', deckBytes: await readExisting(deps.env, path) }, worker(deps))
}

async function render(deps: DeckMethodDeps, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { env } = deps
  const path = resolvePath(env, args.path, 'path')
  if (!DECK_EXT.test(path)) fail('pptx/unsupported-format', englishT('officeFiles:deckMethods.invalidDeckExtension', { file: String(relativePath(env, path)) }))
  const html = await deckHtml(deps, path)
  if (html.slideCount === 0) fail('pptx/slide-range', englishT('officeFiles:deckMethods.deckEmpty'))
  const slides = slideList(args.slides, html.slideCount, MAX_RENDER_SLIDES)
  let folder: string
  if (args.out !== undefined) folder = resolvePath(env, args.out, 'out')
  else folder = nodePath.join(env.root, PROJECT_DIR, 'slides', (await deps.chatId()) ?? 'cli')
  const images = await renderSlides(html, slides, deps.render ?? electronRenderDeps)
  const base = nodePath.basename(path).replace(DECK_EXT, '')
  const out: Array<Record<string, unknown>> = []
  for (const image of images) {
    if (!image.png) { out.push({ slide: image.slide, error: image.error ?? englishT('officeFiles:deckMethods.drawingUnavailable') }); continue }
    const target = await freeName(env.files, nodePath.join(folder, `${base} slide ${image.slide}.png`))
    await env.files.mkdir(folder)
    await env.files.writeBinary(target, image.png)
    // `file` (the runtime's own path) goes only to the agent's extension, which reads the
    // PNG and drops it; every result anyone sees has workspace-relative paths (§7.2).
    out.push({ slide: image.slide, path: relativePath(env, target), ...(deps.withRuntimePaths ? { file: target } : {}), width: image.width, height: image.height })
  }
  return { deck: relativePath(env, path), slides: out, warnings: html.warnings }
}

// --- pdf (REQ-009, REQ-010) --------------------------------------------------------

async function writePdf(deps: DeckMethodDeps, deckPath: string, pdfPath: string, hidden: boolean): Promise<PdfRecord> {
  const { env } = deps
  const html = await deckHtml(deps, deckPath)
  const pages: Array<{ page: number; slide: number }> = []
  html.hidden.forEach((isHidden, i) => { if (hidden || !isHidden) pages.push({ page: pages.length + 1, slide: i + 1 }) })
  if (pages.length === 0) fail('pptx/slide-range', html.slideCount ? englishT('officeFiles:deckMethods.noVisibleSlides') : englishT('officeFiles:deckMethods.deckEmpty'))
  const bytes = await printSlides(html, pages.map(p => p.slide), deps.render ?? electronRenderDeps)
  await writeGuarded(env.files, pdfPath, bytes, { deck: false })
  return { deckPath: relativePath(env, deckPath), pdfPath: relativePath(env, pdfPath), hidden, pages, writtenAt: new Date().toISOString(), sha256: sha256(bytes) }
}

async function reloadPanels(deps: DeckMethodDeps, pdfRel: string, page?: number): Promise<number> {
  const result = await deps.invoke('cate.document.reload', { path: deps.env.toLocator(nodePath.join(deps.env.root, pdfRel)), ...(page ? { page } : {}) })
  return typeof result.reloaded === 'number' ? result.reloaded : 0
}

async function pdf(deps: DeckMethodDeps, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { env } = deps
  const deckPath = resolvePath(env, args.path, 'path')
  if (!DECK_EXT.test(deckPath)) fail('pptx/unsupported-format', englishT('officeFiles:deckMethods.invalidDeckExtension', { file: String(relativePath(env, deckPath)) }))
  await readExisting(env, deckPath)
  const wanted = args.out !== undefined ? resolvePath(env, args.out, 'out') : deckPath.replace(DECK_EXT, '.pdf')
  if (!/\.pdf$/i.test(wanted)) fail('pptx/bad-arguments', englishT('officeFiles:deckMethods.invalidPdfOutput'))
  const hidden = args.hidden === true
  return withRecords(env.root, async () => {
    const records = await readRecords(env.files, env.root)
    const own = (candidate: string) => {
      const record = records.find(r => r.pdfPath === relativePath(env, candidate))
      return !!record && record.deckPath === relativePath(env, deckPath)
    }
    const target = await freeName(env.files, wanted, own)
    // A recorded PDF replaced by some other file is not ours any more (REQ-010 AC4).
    if (own(target) && await env.files.exists(target)) {
      const record = records.find(r => r.pdfPath === relativePath(env, target))!
      if (sha256(await env.files.readBinary(target)) !== record.sha256) {
        await dropRecord(env.files, env.root, record.pdfPath)
        const fresh = await freeName(env.files, wanted)
        return finishPdf(deps, deckPath, fresh, hidden, args.open !== false)
      }
    }
    return finishPdf(deps, deckPath, target, hidden, args.open !== false)
  })
}

async function finishPdf(deps: DeckMethodDeps, deckPath: string, target: string, hidden: boolean, open: boolean): Promise<Record<string, unknown>> {
  const { env } = deps
  const record = await writePdf(deps, deckPath, target, hidden)
  await upsertRecord(env.files, env.root, record)
  const reloadedPanels = await reloadPanels(deps, record.pdfPath)
  let opened = false
  if (open && reloadedPanels === 0) {
    // The bare path: the opener adds the workspace's runtime itself, local or remote.
    const result = await deps.invoke('cate.editor.openFile', { path: target })
    opened = result.ok !== false && !result.error
  }
  return { deck: record.deckPath, pdf: record.pdfPath, pages: record.pages, opened, reloadedPanels }
}

/** REQ-010 AC2: after a deck write, rewrite each PDF recorded for it. Never fails the run. */
async function refreshPdfs(deps: DeckMethodDeps, deckRel: string): Promise<Array<Record<string, unknown>>> {
  const { env } = deps
  return withRecords(env.root, async () => {
    const records = (await readRecords(env.files, env.root)).filter(r => r.deckPath === deckRel)
    const out: Array<Record<string, unknown>> = []
    for (const record of records) {
      const target = nodePath.join(env.root, record.pdfPath)
      try {
        if (sha256(await env.files.readBinary(target)) !== record.sha256) {
          await dropRecord(env.files, env.root, record.pdfPath)
          out.push({ pdf: record.pdfPath, refreshed: false, error: 'pptx/pdf-replaced' })
          continue
        }
        const next = await writePdf(deps, nodePath.join(env.root, deckRel), target, record.hidden)
        await upsertRecord(env.files, env.root, next)
        await reloadPanels(deps, next.pdfPath)
        out.push({ pdf: record.pdfPath, refreshed: true })
      } catch (error) {
        out.push({ pdf: record.pdfPath, refreshed: false, error: toPptxFailure(error, 'pptx/render-failed').code })
      }
    }
    return out
  })
}

// --- dispatch ------------------------------------------------------------------------

export async function runDeckMethod(method: string, args: unknown, deps: DeckMethodDeps): Promise<MethodResult> {
  const input = args && typeof args === 'object' ? args as Record<string, unknown> : {}
  try {
    switch (method) {
      case 'cate.pptx.outline': return { ok: true, ...await outline(deps, input) }
      case 'cate.pptx.run': return { ok: true, ...await run(deps, input) }
      case 'cate.pptx.render': return { ok: true, ...await render(deps, input) }
      case 'cate.pptx.pdf': return { ok: true, ...await pdf(deps, input) }
      default: return { ok: false, code: 'pptx/bad-arguments', message: englishT('officeFiles:deckMethods.unknownMethod', { method: String(method) }) }
    }
  } catch (error) {
    return { ok: false, ...toPptxFailure(error, 'pptx/worker-failed') }
  }
}
