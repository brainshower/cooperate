// T-I-012 (REQ-033 AC1–3, AC6) — main's clipboard write: one `write({ text, html })`
// call carrying the token and a single `span[data-cate-context]`, and a
// throwing write reported as a failure result.
// Test Plans: context-service §4.2.2, video-support §4.6.6
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ write: vi.fn() }))
vi.mock('electron', () => ({ clipboard: { write: h.write }, nativeImage: { createFromBuffer: vi.fn() } }))

import { buildContextToken, decodeContextPayload, type ContextEnvelope } from '../../shared/contextCapture'
import { writeContextReference, writeContextReferenceWithImage } from './clipboard'

const envelope: ContextEnvelope = {
  capturedAt: '2026-09-22T10:00:00.000Z',
  path: [
    { kind: 'workspace', id: 'ws', label: 'Cate' },
    { kind: 'board', id: 'b-1', label: 'Plan' },
    { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary — café 🚀', detail: { truncated: false } },
  ],
  rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
}

beforeEach(() => { h.write.mockReset() })

describe(writeContextReference, () => {
  it('T-I-012 writes text and html in one call: the token, and a single span whose attribute decodes to the envelope', () => {
    const result = writeContextReference(envelope)
    expect(result).toStrictEqual({ ok: true, text: buildContextToken(envelope) })
    expect(h.write).toHaveBeenCalledTimes(1)
    const [payload] = h.write.mock.calls[0] as [{ text: string; html: string }]
    expect(Object.keys(payload).sort()).toStrictEqual(['html', 'text'])
    expect(payload.text).toBe('@context[card:k-73 "Wire PTT turn boundary — café 🚀"]')
    const spans = payload.html.match(/<span[^>]*>/g) ?? []
    expect(spans).toHaveLength(1)
    expect(payload.html.startsWith('<span data-cate-context="')).toBe(true)
    expect(payload.html.endsWith('</span>')).toBe(true)
    const attribute = /data-cate-context="([^"]+)"/.exec(payload.html)![1]
    expect(decodeContextPayload(attribute)).toStrictEqual(envelope)
    // The visible text of the span is the same token (HTML-escaped quotes).
    expect(payload.html).toContain('>@context[card:k-73 &quot;Wire PTT turn boundary — café 🚀&quot;]</span>')
  })

  it('T-I-012 a throwing write returns a failure result instead of throwing', () => {
    h.write.mockImplementation(() => { throw new Error('pasteboard busy') })
    expect(writeContextReference(envelope)).toStrictEqual({ ok: false, error: 'pasteboard busy' })
    // An injected clipboard is used as given (the IPC handler passes Electron's).
    const custom = { write: vi.fn() }
    expect(writeContextReference(envelope, custom).ok).toBe(true)
    expect(custom.write).toHaveBeenCalledTimes(1)
  })
})

// Video Support Test Plan §4.6.6 (REQ-027 AC3, REQ-028 AC1).
describe(writeContextReferenceWithImage, () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const image = { isEmpty: () => false }
  const make = vi.fn(() => image as never)

  it('T-U-052 writes text, html (context payload and the frame path) and the image in one call', () => {
    const result = writeContextReferenceWithImage(envelope, png, '/ws/rec/colors 0-00-02 "1".png', undefined, make)
    expect(result).toStrictEqual({ ok: true, text: buildContextToken(envelope) })
    expect(h.write).toHaveBeenCalledTimes(1)
    const [data] = h.write.mock.calls[0] as [{ text: string; html: string; image: unknown }]
    expect(data.text).toBe(buildContextToken(envelope))
    expect(data.image).toBe(image)
    expect(make).toHaveBeenCalledWith(Buffer.from(png))
    const payload = /data-cate-context="([^"]*)"/.exec(data.html)![1]
    expect(decodeContextPayload(payload)).toStrictEqual(envelope)
    expect(/data-cate-frame-path="([^"]*)"/.exec(data.html)![1]).toBe('/ws/rec/colors 0-00-02 &quot;1&quot;.png')
  })

  it('T-U-052 with no saved file the image and context are still written, without a frame path; bad bytes fail', () => {
    writeContextReferenceWithImage(envelope, png, null, undefined, make)
    expect((h.write.mock.calls[0][0] as { html: string }).html).not.toContain('data-cate-frame-path')
    h.write.mockReset()
    expect(writeContextReferenceWithImage(envelope, png, null, undefined, () => ({ isEmpty: () => true }) as never)).toStrictEqual({ ok: false, error: 'not an image' })
    expect(h.write).not.toHaveBeenCalled()
    h.write.mockImplementation(() => { throw new Error('clipboard busy') })
    expect(writeContextReferenceWithImage(envelope, png, null, undefined, make)).toStrictEqual({ ok: false, error: 'clipboard busy' })
  })
})
