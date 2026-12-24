// Video Support REQ-003: media extensions route to the document panel as
// video/audio; the existing image/PDF/DOCX routing is unchanged.
// Test Plan: video-support §4.2.1
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../stores/appStore', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock(import('../editor/editorReveal'), () => ({ setPendingReveal: vi.fn() }))
import { getDocumentType } from './fileRouting'

describe('file routing (REQ-003)', () => {
  it('T-U-016 maps every video and audio extension, case-insensitively', () => {
    for (const ext of ['mp4', 'm4v', 'mov', 'webm', 'ogv']) {
      expect(getDocumentType(`/w/Call.${ext}`), ext).toBe('video')
      expect(getDocumentType(`/w/Call.${ext.toUpperCase()}`), ext).toBe('video')
    }
    for (const ext of ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'oga', 'flac']) {
      expect(getDocumentType(`/w/memo.${ext}`), ext).toBe('audio')
      expect(getDocumentType(`/w/memo.${ext.toUpperCase()}`), ext).toBe('audio')
    }
    expect(getDocumentType('cate-remote://srv-1/home/me/rec.mp4')).toBe('video')
  })

  it('T-U-017 image, PDF and DOCX mappings are unchanged; unknown extensions give null', () => {
    expect(getDocumentType('/w/a.pdf')).toBe('pdf')
    expect(getDocumentType('/w/a.docx')).toBe('docx')
    for (const ext of ['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp', 'bmp', 'ico', 'tiff', 'tif']) expect(getDocumentType(`/w/a.${ext}`)).toBe('image')
    for (const p of ['/w/a.txt', '/w/a.vtt', '/w/a.avi', '/w/a.mkv', '/w/README', '/w/a.ts']) expect(getDocumentType(p), p).toBeNull()
  })
})
