// @vitest-environment jsdom
// Artifacts REQ-028 (T-U-059): what the frame tells the viewer about an
// artifact's data. The data block is reported once, marked as the baseline,
// before `ready`; after that only what the user changes is reported, and an
// artifact without a data block reports no data at all.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FrameToViewer, ViewerToFrame } from '../shared/artifacts'
import { REPORT_INTERVAL_MS } from './runtime'

// HTML artifacts need neither the JSX compiler nor the bundled libraries.
vi.mock('./modules', () => ({ loadModules: vi.fn(), makeRequire: vi.fn() }))
vi.mock('./compile', () => ({ ARTIFACT_REQUIRE: 'require', compileArtifact: vi.fn() }))

const sent: FrameToViewer[] = []
let deliver: (message: ViewerToFrame) => void = () => {}
const types = () => sent.map(message => message.type)
const html = (data?: unknown) => `<html><body>${data === undefined ? '' : `<script type="application/json" id="artifact-data">${JSON.stringify(data)}</script>`}<p>Checklist</p></body></html>`
const render = async (text: string) => { deliver({ type: 'source', kind: 'html', text }); await vi.advanceTimersByTimeAsync(0) }
const artifactData = () => (window as unknown as { artifactData: { get(): unknown; set(value: unknown): boolean } }).artifactData

beforeAll(async () => {
  document.body.innerHTML = '<div id="artifact-root"></div>'
  ;(window as unknown as { artifactHost: unknown }).artifactHost = {
    send: (message: FrameToViewer) => { sent.push(message) },
    onMessage: (handler: (message: ViewerToFrame) => void) => { deliver = handler },
  }
  await import('./main')
})
beforeEach(() => { vi.useFakeTimers(); sent.length = 0 })

describe('what the frame reports about the data block', () => {
  const block = { tasks: [{ id: 't1', done: false }, { id: 't2', done: true }] }

  it('T-U-059 a rendered version reports its data block once, marked initial, before ready', async () => {
    await render(html(block))
    expect(sent).toStrictEqual([{ type: 'data', value: block, initial: true }, { type: 'ready' }])
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS * 4)
    expect(types()).toStrictEqual(['data', 'ready'])
  })

  it('T-U-059 an artifact with no data block reports ready and never any data', async () => {
    await render(html())
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS * 4)
    expect(sent).toStrictEqual([{ type: 'ready' }])
  })

  it('T-U-059 a change is reported without the initial mark, at most once every 250 ms', async () => {
    await render(html(block))
    sent.length = 0
    const ticked = { tasks: [{ id: 't1', done: true }, { id: 't2', done: true }] }
    artifactData().set({ tasks: [{ id: 't1', done: true }, { id: 't2', done: false }] })
    artifactData().set(ticked)
    expect(sent).toStrictEqual([])
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS)
    expect(sent).toStrictEqual([{ type: 'data', value: ticked }])
  })

  it('T-U-059 a theme switch reports nothing and keeps the changed data', async () => {
    await render(html(block))
    const ticked = { tasks: [{ id: 't1', done: true }, { id: 't2', done: true }] }
    artifactData().set(ticked)
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS)
    sent.length = 0
    deliver({ type: 'theme', theme: { type: 'light', vars: { '--background': '#ffffff' } } })
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS * 4)
    expect(sent).toStrictEqual([])
    expect(artifactData().get()).toStrictEqual(ticked)
    expect(document.getElementById('artifact-root')!.textContent).toContain('Checklist')
  })

  it('T-U-059 a new version reports its own data block as the baseline, whatever the one before held', async () => {
    await render(html(block))
    artifactData().set({ tasks: [] })
    sent.length = 0
    const next = { done: ['t1'], open: [] }
    await render(html(next))
    expect(sent).toStrictEqual([{ type: 'data', value: next, initial: true }, { type: 'ready' }])
    // The change pending in the version that was replaced is never reported.
    await vi.advanceTimersByTimeAsync(REPORT_INTERVAL_MS * 4)
    expect(types()).toStrictEqual(['data', 'ready'])
  })

  it('T-E-035: a source sent with the user\'s unsent data starts from it; the baseline is still the data block', async () => {
    const ticked = { tasks: [{ id: 't1', done: true }, { id: 't2', done: true }] }
    deliver({ type: 'source', kind: 'html', text: html(block), data: ticked })
    await vi.advanceTimersByTimeAsync(0)
    expect(artifactData().get()).toStrictEqual(ticked)
    expect(sent).toStrictEqual([{ type: 'data', value: block, initial: true }, { type: 'ready' }])
    // Discard in the frame goes back to the data block, not to what was handed back.
    deliver({ type: 'data:reset' })
    expect(artifactData().get()).toStrictEqual(block)
  })

  it('T-E-035: unsent data that is not valid JSON data is ignored, and the data block is used', async () => {
    deliver({ type: 'source', kind: 'html', text: html(block), data: { bad: () => 1 } as unknown })
    await vi.advanceTimersByTimeAsync(0)
    expect(artifactData().get()).toStrictEqual(block)
  })

  it('T-U-059 an invalid data block reports the error and no data', async () => {
    await render('<html><body><script type="application/json" id="artifact-data">{ nope </script></body></html>')
    expect(types()).toStrictEqual(['error'])
  })
})
