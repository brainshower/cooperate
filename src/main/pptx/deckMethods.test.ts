// PPTX Presentations — the cate.pptx.* methods (REQ-003–REQ-010).
// Test Plan §4.1.3, §4.2.1–§4.2.7. Real deck operations in-process, an
// in-memory workspace, and a fake render window.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Presentation } from 'pptx-ts/read'
import { runDeckMethod, type DeckEnv, type DeckMethodDeps } from './deckMethods'
import { htmlOp, outlineOp, runOp } from './worker/deckOps'
import { sha256 } from './deckWrite'
import { memoryFiles } from './deckFilesInMemory'
import type { DeckWorker, WorkerFactory } from './deckWorkerClient'
import type { RenderDeps } from './slideRender'
import type { WorkerToMain } from './workerProtocol'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const FIXTURES = join(__dirname, '../../../e2e/fixtures/pptx')
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)))
const ROOT = '/ws'

/** Runs the worker's operations in-process, answering readImage like the real worker. */
const inProcessWorker: WorkerFactory = request => {
  const listeners: Record<string, Array<(value: never) => void>> = {}
  let imageReply: ((message: { bytes?: Uint8Array; error?: string; code?: string }) => void) | undefined
  const emit = (event: string, value: unknown) => (listeners[event] ?? []).forEach(fn => fn(value as never))
  const worker: DeckWorker = {
    on(event: string, listener: (value: never) => void) { (listeners[event] ??= []).push(listener); return worker },
    postMessage(message: { bytes?: Uint8Array; error?: string; code?: string }) { imageReply?.(message) },
    terminate() { return 0 },
  } as unknown as DeckWorker
  queueMicrotask(async () => {
    const readImage = (path: string) => new Promise<Uint8Array>((resolve, reject) => {
      imageReply = message => message.bytes ? resolve(message.bytes) : reject(Object.assign(new Error(message.error), { code: message.code }))
      emit('message', { type: 'readImage', id: 1, path } satisfies WorkerToMain)
    })
    try {
      const result = request.op === 'outline' ? await outlineOp(request.deckBytes, request.deckPath, request.cursor)
        : request.op === 'run' ? await runOp({ ...request, readImage })
          : await htmlOp(request.deckBytes)
      emit('message', { type: 'reply', reply: { ok: true, result } })
    } catch (error) {
      const e = error as { code?: string; message?: string }
      emit('message', { type: 'reply', reply: { ok: false, code: e.code ?? 'pptx/worker-failed', message: e.message ?? String(error) } })
    }
  })
  return worker
}

function fakeRender(): RenderDeps & { printed: number[][] } {
  const printed: number[][] = []
  let shownCss = ''
  return {
    printed,
    createWindow: () => {
      // Each window starts with no inserted CSS, like a real one.
      shownCss = ''
      return {
      loadFile: async () => {},
      insertCSS: async css => { shownCss += css; return String(shownCss.length) },
      removeInsertedCSS: async () => {},
      capturePng: async (w, h) => new Uint8Array([w % 256, h % 256, 1]),
      printToPdf: async () => {
        // The slides the rule that shows slides names (the break rules name some of them again).
        const shownRule = /((?:\.pxh-slide\[data-pxh-slide="\d+"\],?)+)\{display:block/.exec(shownCss)?.[1] ?? ''
        const slides = [...shownRule.matchAll(/data-pxh-slide="(\d+)"/g)].map(m => Number(m[1]))
        printed.push(slides)
        return new TextEncoder().encode(`%PDF ${slides.join(',')} ${Math.random()}`)
      },
      destroy: () => {},
      }
    },
    writeTemp: async () => '/tmp/x.html',
    removeTemp: async () => {},
    settle: async () => {},
    timeoutMs: 5000,
  }
}

function setup(files: Record<string, Uint8Array> = {}, extra: Partial<DeckMethodDeps> = {}) {
  const store = memoryFiles(Object.fromEntries(Object.entries(files).map(([k, v]) => [`${ROOT}/${k}`, v])))
  const env: DeckEnv = { root: ROOT, files: store, toLocator: p => p, fromLocator: p => p.startsWith('remote://') ? null : p }
  const invoke = vi.fn(async (method: string, _args: Record<string, unknown>): Promise<Record<string, unknown>> => method === 'cate.document.reload' ? { reloaded: 0 } : { ok: true })
  const render = fakeRender()
  const deps: DeckMethodDeps = { env, chatId: async () => 'chat-1', invoke, createWorker: inProcessWorker, render, ...extra }
  const call = (method: string, args: Record<string, unknown>) => runDeckMethod(`cate.pptx.${method}`, args, deps) as Promise<Record<string, unknown>>
  return { store, call, invoke, render, deps }
}

describe('PowerPoint save validation and reorder', () => {
  const damage = `export default ({ deck }) => {
    const s = deck.slides[0]
    const ns = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    const xfrm = s.shapes[0].element_.getElementsByTagNameNS(ns, 'xfrm')[0]
    xfrm.getElementsByTagNameNS(ns, 'ext')[0].removeAttribute('cx')
    s.markDirty()
  }`

  it('keeps existing files and derived PDFs unchanged on a strict refusal, and honors an explicit override', async () => {
    const input = fixture('colors.pptx')
    const { call, store, render } = setup({ 'colors.pptx': input })
    await expect(call('pdf', { path: 'colors.pptx', open: false })).resolves.toMatchObject({ ok: true })
    const pdf = await store.readBinary('/ws/colors.pdf')
    await expect(call('run', { path: 'colors.pptx', script: damage })).resolves.toMatchObject({
      ok: false, wrote: false, code: 'pptx/invalid-output', valid: false, pdfs: [],
      warnings: [{ code: 'pptx/xfrm-incomplete', slide: 1 }],
    })
    await expect(store.readBinary('/ws/colors.pptx')).resolves.toStrictEqual(input)
    await expect(store.readBinary('/ws/colors.pdf')).resolves.toStrictEqual(pdf)
    expect(render.printed).toHaveLength(1)
    await expect(call('run', { path: 'colors.pptx', script: damage, strict: false })).resolves.toMatchObject({
      ok: true, wrote: true, valid: false, warnings: [{ code: 'pptx/xfrm-incomplete' }],
    })
    await expect(call('render', { path: 'colors.pptx', slides: [1] })).resolves.toMatchObject({
      ok: true, slides: [{ slide: 1, path: expect.stringMatching(/\.png$/) }],
      warnings: expect.arrayContaining([expect.objectContaining({ code: 'pptx/xfrm-incomplete' })]),
    })
  })

  it('leaves a new output path absent when candidate validation fails', async () => {
    const { call, store } = setup({ 'source.pptx': fixture('colors.pptx') })
    await expect(call('run', { path: 'new.pptx', from: 'source.pptx', keepSlides: true, script: damage })).resolves.toMatchObject({
      ok: false, wrote: false, code: 'pptx/invalid-output', valid: false,
    })
    await expect(store.exists('/ws/new.pptx')).resolves.toBe(false)
  })

  it('reports the new positions of slides reordered by a script', async () => {
    const { call, store } = setup({ 'long.pptx': fixture('long.pptx') })
    const original = await Presentation.load(await store.readBinary('/ws/long.pptx'))
    await expect(call('run', { path: 'long.pptx', script: 'export default ({ deck }) => deck.moveSlide(0, 2)' })).resolves.toMatchObject({
      ok: true, wrote: true, valid: true, warnings: [], changedSlides: [1, 2, 3],
    })
    const after = await Presentation.load(await store.readBinary('/ws/long.pptx'))
    expect(after.slides.slice(0, 3).map(slide => slide.slideId)).toStrictEqual([original.slides[1]!.slideId, original.slides[2]!.slideId, original.slides[0]!.slideId])
  })
})

describe('cate.pptx.outline (REQ-005)', () => {
  it('T-U-026 reports bad input with codes, never throwing', async () => {
    const { call } = setup({ 'bad.pptx': fixture('not-a-deck.pptx'), 'old.ppt': new Uint8Array([1]) })
    await expect(call('outline', { path: 'bad.pptx' })).resolves.toMatchObject({ ok: false, code: 'pptx/not-a-deck' })
    await expect(call('outline', { path: 'old.ppt' })).resolves.toMatchObject({ ok: false, code: 'pptx/unsupported-format' })
    await expect(call('outline', { path: 'missing.pptx' })).resolves.toMatchObject({ ok: false, code: 'pptx/not-found' })
    await expect(call('outline', { path: '../outside.pptx' })).resolves.toMatchObject({ ok: false, code: 'pptx/outside-workspace' })
    await expect(call('outline', { path: '/elsewhere/x.pptx' })).resolves.toMatchObject({ ok: false, code: 'pptx/outside-workspace' })
  })

  it('T-U-024 outlines a .potx template', async () => {
    const { call } = setup({ 'brand.potx': fixture('brand.potx') })
    const outline = await call('outline', { path: 'brand.potx' })
    expect(outline.ok).toBe(true)
    expect((outline.layouts as Array<{ name: string }>).map(l => l.name)).toStrictEqual(expect.arrayContaining(['Title Slide', 'Title and Content']))
  })

  it('T-U-021 a missing path is pptx/bad-arguments naming it', async () => {
    const { call } = setup()
    await expect(call('outline', {})).resolves.toMatchObject({ ok: false, code: 'pptx/bad-arguments', message: expect.stringContaining('path') })
  })
})

describe('cate.pptx.run (REQ-003, REQ-006, REQ-007)', () => {
  it('T-U-028 from a .potx creates a .pptx with its layouts and no slides', async () => {
    const { call, store } = setup({ 'brand.potx': fixture('brand.potx') })
    const result = await call('run', { path: 'out/new.pptx', from: 'brand.potx', script: 'export default () => {}' })
    expect(result).toMatchObject({ ok: true, created: true, slideCount: 0, deck: 'out/new.pptx', from: 'brand.potx' })
    const deck = await Presentation.load(store.data.get(`${ROOT}/out/new.pptx`)!)
    expect(deck.layouts().map(l => l.name)).toStrictEqual(expect.arrayContaining(['Title Slide', 'Title and Content']))
    const types = new TextDecoder().decode((await import('fflate')).unzipSync(store.data.get(`${ROOT}/out/new.pptx`)!)['[Content_Types].xml']!)
    expect(types).toContain('presentation.main+xml')
  })

  it('T-U-014 the starting file is unchanged after a success and after a failure', async () => {
    const template = fixture('brand.potx')
    const { call, store } = setup({ 'brand.potx': template })
    const written: string[] = []
    const write = store.writeBinary.bind(store)
    store.writeBinary = async (path, bytes) => { written.push(path); return write(path, bytes) }
    await call('run', { path: 'a.pptx', from: 'brand.potx', script: 'export default () => {}' })
    expect(written).toStrictEqual([`${ROOT}/a.pptx`])
    await expect(call('run', { path: 'b.pptx', from: 'brand.potx', script: 'export default () => { throw new Error("x") }' })).resolves.toMatchObject({ ok: false, code: 'pptx/script-error' })
    expect(sha256(store.data.get(`${ROOT}/brand.potx`)!)).toBe(sha256(template))
    expect(store.data.has(`${ROOT}/b.pptx`)).toBe(false)
    // The starting file was never written to, not even with the same bytes.
    expect(written).not.toContain(`${ROOT}/brand.potx`)
  })

  it('T-U-015 from onto an existing path is refused before the worker starts', async () => {
    const createWorker = vi.fn(inProcessWorker)
    const { call } = setup({ 'brand.potx': fixture('brand.potx'), 'a.pptx': fixture('colors.pptx') }, { createWorker })
    await expect(call('run', { path: 'a.pptx', from: 'brand.potx', script: 'export default () => {}' })).resolves.toMatchObject({ ok: false, code: 'pptx/exists' })
    expect(createWorker).not.toHaveBeenCalled()
  })

  it('T-U-030 validates the path and the starting file', async () => {
    const { call } = setup({ 'old.ppt': new Uint8Array([1]), 'bad.potx': fixture('not-a-deck.pptx') })
    await expect(call('run', { path: 'x.key', script: 'export default () => {}' })).resolves.toMatchObject({ ok: false, code: 'pptx/not-pptx' })
    await expect(call('run', { path: 'x.pptx', from: 'old.ppt', script: 'export default () => {}' })).resolves.toMatchObject({ ok: false, code: 'pptx/unsupported-format' })
    await expect(call('run', { path: 'x.pptx', from: 'bad.potx', script: 'export default () => {}' })).resolves.toMatchObject({ ok: false, code: 'pptx/not-a-deck' })
  })

  it('T-U-031 a new deck in a missing folder inside the workspace is created; outside is refused', async () => {
    const { call, store } = setup()
    await expect(call('run', { path: 'deep/new/blank.pptx', script: 'export default () => {}' })).resolves.toMatchObject({ ok: true, created: true })
    expect(store.data.has(`${ROOT}/deep/new/blank.pptx`)).toBe(true)
    await expect(call('run', { path: '../escape.pptx', script: 'export default () => {}' })).resolves.toMatchObject({ ok: false, code: 'pptx/outside-workspace' })
  })

  it('T-U-040 a script that changes nothing writes nothing', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx') })
    const write = vi.spyOn(store, 'writeBinary')
    await expect(call('run', { path: 'c.pptx', script: 'export default () => {}' })).resolves.toMatchObject({ ok: true, changedSlides: [], created: false })
    expect(write).not.toHaveBeenCalled()
  })

  it('T-U-007 readImage reads inside the workspace and refuses outside', async () => {
    const { call } = setup({ 'c.pptx': fixture('colors.pptx'), 'logo.png': fixture('logo.png') })
    const inside = await call('run', { path: 'c.pptx', script: 'export default async ({ readImage }) => (await readImage("logo.png")).length' })
    expect(inside).toMatchObject({ ok: true, returned: fixture('logo.png').length })
    const outside = await call('run', { path: 'c.pptx', script: 'export default async ({ readImage }) => readImage("../secret.png")' })
    expect(outside).toMatchObject({ ok: false, code: 'pptx/script-error' })
    expect(String(outside.message)).toContain('outside the workspace')
  })

  it('T-U-013 an open PowerPoint owner file blocks the write', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx'), '~$c.pptx': new Uint8Array([1]) })
    const before = sha256(store.data.get(`${ROOT}/c.pptx`)!)
    await expect(call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.slides[0].hidden = true }' })).resolves.toMatchObject({ ok: false, code: 'pptx/open-in-powerpoint' })
    expect(sha256(store.data.get(`${ROOT}/c.pptx`)!)).toBe(before)
  })

  it('T-U-012 a deck changed while the script ran is not overwritten', async () => {
    const { call, store, deps } = setup({ 'c.pptx': fixture('colors.pptx') })
    const realRead = store.readBinary.bind(store)
    let reads = 0
    store.readBinary = async path => { reads++; if (reads === 2) store.data.set(`${ROOT}/c.pptx`, fixture('brand.potx')); return realRead(path) }
    void deps
    await expect(call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.slides[0].hidden = true }' })).resolves.toMatchObject({ ok: false, code: 'pptx/changed-on-disk' })
  })
})

describe('cate.pptx.render (REQ-008)', () => {
  it('T-U-041 validates the slide list', async () => {
    const { call } = setup({ 'c.pptx': fixture('colors.pptx') })
    for (const slides of [[], [0], [5], [1, 1], Array.from({ length: 11 }, (_v, i) => i + 1), undefined]) {
      await expect(call('render', { path: 'c.pptx', slides })).resolves.toMatchObject({ ok: false, code: 'pptx/slide-range' })
    }
    // The refusal names the values that are wrong.
    await expect(call('render', { path: 'c.pptx', slides: [2, 0, 7] })).resolves.toMatchObject({ code: 'pptx/slide-range', message: expect.stringContaining('0, 7') })
    await expect(call('render', { path: 'c.pptx', slides: [1, 2, 1] })).resolves.toMatchObject({ code: 'pptx/slide-range', message: expect.stringContaining('once') })
  })

  it('T-U-042 results show workspace-relative paths; only the agent\'s extension also gets the runtime path to read the PNG', async () => {
    const forCli = await setup({ 'c.pptx': fixture('colors.pptx') }).call('render', { path: 'c.pptx', slides: [1] })
    expect(JSON.stringify(forCli)).not.toContain(ROOT)
    const agent = setup({ 'c.pptx': fixture('colors.pptx') }, { withRuntimePaths: true })
    const forAgent = await agent.call('render', { path: 'c.pptx', slides: [1] })
    expect((forAgent.slides as Array<{ file?: string }>)[0]!.file).toBe(`${ROOT}/${TEST_PROJECT_DIR}/slides/chat-1/c slide 1.png`)
  })

  it('T-U-041 a deck with no slides has nothing to render', async () => {
    const shell = await (await Presentation.fromTemplate(fixture('brand.potx'))).save()
    const { call } = setup({ 'shell.pptx': shell })
    await expect(call('render', { path: 'shell.pptx', slides: [1] })).resolves.toMatchObject({ ok: false, code: 'pptx/slide-range' })
  })

  it('T-U-042 saves images in the chat folder, numbering taken names; the CLI uses its own folder', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx'), [`${TEST_PROJECT_DIR}/slides/chat-1/c slide 2.png`]: new Uint8Array([9]) })
    const result = await call('render', { path: 'c.pptx', slides: [1, 2] })
    expect(result.ok).toBe(true)
    expect((result.slides as Array<{ path: string; width: number; height: number }>).map(s => s.path)).toStrictEqual([`${TEST_PROJECT_DIR}/slides/chat-1/c slide 1.png`, `${TEST_PROJECT_DIR}/slides/chat-1/c slide 2 2.png`])
    expect((result.slides as Array<{ width: number; height: number }>)[0]).toMatchObject({ width: 1600, height: 900 })
    expect(store.data.get(`${ROOT}/${TEST_PROJECT_DIR}/slides/chat-1/c slide 2.png`)).toStrictEqual(new Uint8Array([9]))
    const cli = setup({ 'c.pptx': fixture('colors.pptx') }, { chatId: async () => null })
    const cliResult = await cli.call('render', { path: 'c.pptx', slides: [4] })
    expect((cliResult.slides as Array<{ path: string }>)[0]!.path).toBe(`${TEST_PROJECT_DIR}/slides/cli/c slide 4.png`)
  })
})

describe('cate.pptx.pdf and its record (REQ-009, REQ-010)', () => {
  it('T-U-048 leaves hidden slides out and maps pages to slides; hidden:true keeps them', async () => {
    const { call, render } = setup({ 'c.pptx': fixture('colors.pptx') })
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ ok: true, pdf: 'c.pdf', pages: [{ page: 1, slide: 1 }, { page: 2, slide: 2 }, { page: 3, slide: 4 }] })
    expect(render.printed[0]).toStrictEqual([1, 2, 4])
    await expect(call('pdf', { path: 'c.pptx', out: 'all.pdf', hidden: true })).resolves.toMatchObject({ ok: true, pdf: 'all.pdf', pages: expect.arrayContaining([{ page: 3, slide: 3 }]) })
  })

  it('T-U-049 never replaces a PDF it did not make; replaces its own in place', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx'), 'c.pdf': new TextEncoder().encode('someone else') })
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ ok: true, pdf: 'c 2.pdf' })
    expect(new TextDecoder().decode(store.data.get(`${ROOT}/c.pdf`))).toBe('someone else')
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ ok: true, pdf: 'c 2.pdf' })
  })

  it('T-U-050 / T-U-057 records the PDF; outline on it maps pages to slides; an unknown PDF is refused', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx'), 'other.pdf': new Uint8Array([1]) })
    await call('pdf', { path: 'c.pptx' })
    const record = JSON.parse(new TextDecoder().decode(store.data.get(`${ROOT}/${TEST_PROJECT_DIR}/pptx/pdfs.json`)))
    expect(record.records).toHaveLength(1)
    expect(record.records[0]).toMatchObject({ deckPath: 'c.pptx', pdfPath: 'c.pdf', hidden: false })
    const outline = await call('outline', { path: 'c.pdf' })
    expect(outline).toMatchObject({ ok: true, deck: 'c.pptx', pdf: { path: 'c.pdf', pages: [{ page: 1, slide: 1 }, { page: 2, slide: 2 }, { page: 3, slide: 4 }] } })
    await expect(call('outline', { path: 'other.pdf' })).resolves.toMatchObject({ ok: false, code: 'pptx/not-a-deck-pdf' })
  })

  it('T-U-051 a run refreshes the recorded PDF and reloads its panels', async () => {
    const { call, store, invoke } = setup({ 'c.pptx': fixture('colors.pptx') })
    await call('pdf', { path: 'c.pptx', open: false })
    const before = store.data.get(`${ROOT}/c.pdf`)
    invoke.mockClear()
    const result = await call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.slides[2].hidden = false }' })
    expect(result).toMatchObject({ ok: true, pdfs: [{ pdf: 'c.pdf', refreshed: true }] })
    expect(store.data.get(`${ROOT}/c.pdf`)).not.toStrictEqual(before)
    expect(invoke).toHaveBeenCalledWith('cate.document.reload', expect.objectContaining({ path: `${ROOT}/c.pdf` }))
    const record = JSON.parse(new TextDecoder().decode(store.data.get(`${ROOT}/${TEST_PROJECT_DIR}/pptx/pdfs.json`)))
    expect(record.records[0].pages).toHaveLength(4)
  })

  it('T-U-054 a recorded PDF replaced by another file is left alone and dropped', async () => {
    const { call, store } = setup({ 'c.pptx': fixture('colors.pptx') })
    await call('pdf', { path: 'c.pptx', open: false })
    store.data.set(`${ROOT}/c.pdf`, new TextEncoder().encode('replaced'))
    const result = await call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.slides[0].hidden = true }' })
    expect(result).toMatchObject({ ok: true, pdfs: [{ pdf: 'c.pdf', refreshed: false, error: 'pptx/pdf-replaced' }] })
    expect(new TextDecoder().decode(store.data.get(`${ROOT}/c.pdf`))).toBe('replaced')
  })

  it('T-U-052 a failing refresh does not fail the run', async () => {
    const render = fakeRender()
    const { call } = setup({ 'c.pptx': fixture('colors.pptx') }, { render })
    await call('pdf', { path: 'c.pptx', open: false })
    render.createWindow = () => { throw new Error('no window') }
    const result = await call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.slides[0].hidden = true }' })
    expect(result).toMatchObject({ ok: true, pdfs: [{ pdf: 'c.pdf', refreshed: false, error: 'pptx/render-failed' }] })
  })

  it('opens a new PDF unless asked not to; reloads instead of opening when a panel shows it', async () => {
    const { call, invoke } = setup({ 'c.pptx': fixture('colors.pptx') })
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ opened: true, reloadedPanels: 0 })
    expect(invoke).toHaveBeenCalledWith('cate.editor.openFile', { path: `${ROOT}/c.pdf` })
    invoke.mockImplementation(async (method: string) => method === 'cate.document.reload' ? { reloaded: 1 } : { ok: true })
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ opened: false, reloadedPanels: 1 })
  })

  it('in a remote workspace opens the PDF by its bare path and reloads panels by its locator', async () => {
    const { call, invoke, deps } = setup({ 'c.pptx': fixture('colors.pptx') })
    deps.env.toLocator = p => `cooperate-runtime://srv_1${p}`
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ opened: true })
    expect(invoke).toHaveBeenCalledWith('cate.document.reload', { path: `cooperate-runtime://srv_1${ROOT}/c.pdf` })
    expect(invoke).toHaveBeenCalledWith('cate.editor.openFile', { path: `${ROOT}/c.pdf` })
  })

  it('T-U-083 a PDF made after a run that adds a slide maps and prints the new slide; the export before it did not', async () => {
    const { call, render } = setup({ 'c.pptx': fixture('colors.pptx') })
    await expect(call('pdf', { path: 'c.pptx', out: 'before.pdf', open: false })).resolves.toMatchObject({ ok: true, pages: [{ page: 1, slide: 1 }, { page: 2, slide: 2 }, { page: 3, slide: 4 }] })
    const added = await call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { deck.cloneSlide(0, { at: deck.slides.length }) }' })
    expect(added).toMatchObject({ ok: true, slideCount: 5 })
    const after = await call('pdf', { path: 'c.pptx', out: 'after.pdf', open: false })
    expect(after).toMatchObject({ ok: true, pages: [{ page: 1, slide: 1 }, { page: 2, slide: 2 }, { page: 3, slide: 4 }, { page: 4, slide: 5 }] })
    expect(render.printed.at(-1)).toStrictEqual([1, 2, 4, 5])
  })

  it('a deck of only hidden slides has no visible slides to print', async () => {
    const { call } = setup({ 'c.pptx': fixture('colors.pptx') })
    await call('run', { path: 'c.pptx', script: 'export default ({ deck }) => { for (const s of deck.slides) s.hidden = true }' })
    await expect(call('pdf', { path: 'c.pptx' })).resolves.toMatchObject({ ok: false, code: 'pptx/slide-range', message: 'no visible slides' })
  })
})
