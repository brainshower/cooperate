// PPTX Presentations — the deck worker client (REQ-002). Test Plan §4.1.2.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runInWorker, SCRIPT_TIMEOUT_MS, TIMEOUT_GRACE_MS, WORKER_MEMORY_MB, workerScriptPath, type DeckWorker } from './deckWorkerClient'
import type { WorkerRequest, WorkerToMain } from './workerProtocol'

vi.mock('node:worker_threads', () => ({ Worker: vi.fn() }))

function fakeWorker() {
  const listeners: Record<string, Array<(value: unknown) => void>> = {}
  const posted: unknown[] = []
  const worker = {
    on: (event: string, fn: (value: unknown) => void) => { (listeners[event] ??= []).push(fn); return worker },
    postMessage: (message: unknown) => { posted.push(message) },
    terminate: vi.fn(() => 0),
    emit: (event: string, value: unknown) => (listeners[event] ?? []).forEach(fn => fn(value)),
    posted,
  }
  return worker
}

const outline: WorkerRequest = { op: 'outline', deckBytes: new Uint8Array([1]), deckPath: 'd.pptx' }
const noImage = async () => new Uint8Array()

afterEach(() => { vi.useRealTimers() })

describe('deck worker client (REQ-002)', () => {
  it('T-U-005 stops a worker that never answers and reports pptx/timeout', async () => {
    vi.useFakeTimers()
    const worker = fakeWorker()
    const pending = runInWorker(outline, { createWorker: () => worker as unknown as DeckWorker, readImage: noImage })
    const settled = expect(pending).rejects.toMatchObject({ code: 'pptx/timeout' })
    await vi.advanceTimersByTimeAsync(SCRIPT_TIMEOUT_MS + TIMEOUT_GRACE_MS + 1)
    await settled
    expect(worker.terminate).toHaveBeenCalled()
  })

  it('T-U-006 a worker that crashes or exits gives pptx/worker-failed', async () => {
    const crashing = fakeWorker()
    const crashed = runInWorker(outline, { createWorker: () => crashing as unknown as DeckWorker, readImage: noImage })
    crashing.emit('error', new Error('out of memory'))
    await expect(crashed).rejects.toMatchObject({ code: 'pptx/worker-failed', message: expect.stringContaining('out of memory') })
    const exiting = fakeWorker()
    const exited = runInWorker(outline, { createWorker: () => exiting as unknown as DeckWorker, readImage: noImage })
    exiting.emit('exit', 1)
    await expect(exited).rejects.toMatchObject({ code: 'pptx/worker-failed' })
  })

  it('T-U-007 answers readImage with the bytes, or a refusal with its code', async () => {
    const worker = fakeWorker()
    const readImage = vi.fn(async (path: string) => {
      if (path === 'logo.png') return new Uint8Array([7])
      throw Object.assign(new Error('outside'), { code: 'pptx/outside-workspace' })
    })
    const pending = runInWorker(outline, { createWorker: () => worker as unknown as DeckWorker, readImage })
    worker.emit('message', { type: 'readImage', id: 1, path: 'logo.png' } satisfies WorkerToMain)
    worker.emit('message', { type: 'readImage', id: 2, path: '../x.png' } satisfies WorkerToMain)
    await vi.waitFor(() => expect(worker.posted).toHaveLength(2))
    expect(worker.posted).toContainEqual({ type: 'image', id: 1, bytes: new Uint8Array([7]) })
    expect(worker.posted).toContainEqual(expect.objectContaining({ type: 'image', id: 2, error: 'outside' }))
    worker.emit('message', { type: 'reply', reply: { ok: true, result: { slideCount: 0 } } })
    await expect(pending).resolves.toStrictEqual({ slideCount: 0 })
  })

  it('T-U-010 starts the real worker with an empty environment and a memory limit, and stops it after the reply', async () => {
    const { Worker } = await import('node:worker_threads')
    const instance = fakeWorker()
    vi.mocked(Worker).mockImplementation(function () { return instance } as never)
    const pending = runInWorker(outline, { readImage: noImage })
    expect(Worker).toHaveBeenCalledWith(expect.stringMatching(/pptxWorker\.js$/), expect.objectContaining({ env: {}, resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY_MB }, workerData: outline }))
    instance.emit('message', { type: 'reply', reply: { ok: false, code: 'pptx/not-a-deck', message: 'no' } })
    await expect(pending).rejects.toMatchObject({ code: 'pptx/not-a-deck' })
    expect(instance.terminate).toHaveBeenCalled()
  })

  it('T-U-010 finds the built worker under the app root, wherever the bundler put this module', () => {
    expect(workerScriptPath('/Applications/CoOperate.app/Contents/Resources/app.asar')).toBe('/Applications/CoOperate.app/Contents/Resources/app.asar/dist/main/pptxWorker.js')
  })

  it('passes the script time limit to a run', async () => {
    const created: WorkerRequest[] = []
    const worker = fakeWorker()
    const pending = runInWorker({ op: 'run', deckBytes: null, fromBytes: null, keepSlides: false, script: 'x' }, { createWorker: request => { created.push(request); return worker as unknown as DeckWorker }, readImage: noImage })
    worker.emit('message', { type: 'reply', reply: { ok: true, result: {} } })
    await pending
    expect(created[0]).toMatchObject({ op: 'run', timeoutMs: SCRIPT_TIMEOUT_MS })
  })
})
