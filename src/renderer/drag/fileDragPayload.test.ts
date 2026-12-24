import { describe, expect, it, vi } from 'vitest'
import {
  CATE_FILE_LINE_MIME,
  CATE_FILE_MIME,
  CATE_FILES_MIME,
  CHAT_DRAG_MIME,
  hasCateFileDrag,
  hasChatDrag,
  readCateFileLocation,
  readCateFilePaths,
  readChatDrag,
  setChatDrag,
  writeCateFileDrag,
  readThingDrag,
  THING_DRAG_MIME,
  writeThingDrag,
} from './fileDragPayload'

function transfer(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    setData: vi.fn((type: string, value: string) => data.set(type, value)),
    getData: vi.fn((type: string) => data.get(type) ?? ''),
  }
}

describe('Cate file drag payload', () => {
  it('writes and reads multi-file and line-location payloads', () => {
    const dt = transfer()
    writeCateFileDrag(dt, ['/a.ts', '/b.ts'], { path: '/a.ts', line: 12, column: 4 })

    expect(dt.data.get(CATE_FILE_MIME)).toBe('/a.ts')
    expect(dt.data.get(CATE_FILES_MIME)).toBe('["/a.ts","/b.ts"]')
    expect(readCateFilePaths(dt)).toStrictEqual(['/a.ts', '/b.ts'])
    expect(readCateFileLocation(dt)).toStrictEqual({ path: '/a.ts', line: 12, column: 4 })
  })

  it('falls back to the single-file payload and tolerates malformed optional data', () => {
    const dt = transfer({
      [CATE_FILE_MIME]: '/single.ts',
      [CATE_FILES_MIME]: '{broken',
      [CATE_FILE_LINE_MIME]: JSON.stringify({ path: '/single.ts', line: 2 }),
    })

    expect(readCateFilePaths(dt)).toStrictEqual(['/single.ts'])
    expect(readCateFileLocation(dt)).toStrictEqual({ path: '/single.ts', line: 2, column: 1 })
    dt.data.set(CATE_FILE_LINE_MIME, JSON.stringify({ path: 42, line: 'bad' }))
    expect(readCateFileLocation(dt)).toBeNull()
  })

  it('detects Cate file payload types and ignores empty writes', () => {
    expect(hasCateFileDrag({ types: [CATE_FILES_MIME] })).toBe(true)
    expect(hasCateFileDrag({ types: ['text/plain'] })).toBe(false)
    expect(hasCateFileDrag(null)).toBe(false)

    const dt = transfer()
    writeCateFileDrag(dt, [])
    expect(dt.setData).not.toHaveBeenCalled()
  })
})

describe('Chat drag payload', () => {
  it('round-trips a durable Cate Agent chat', () => {
    const dt = transfer()
    setChatDrag(dt, { chatId: 'chat-1', rootPath: '/repo' })

    expect(dt.data.get(CHAT_DRAG_MIME)).toBeTruthy()
    expect(readChatDrag(dt)).toStrictEqual({ chatId: 'chat-1', rootPath: '/repo' })
  })

  it('detects a chat drag by type (the terminal-panel drop guard)', () => {
    // TerminalPanel.handleDrop guards on this so a dropped chat bubbles to the
    // canvas / dock zone instead of being swallowed as a (non-existent) file path.
    expect(hasChatDrag({ types: [CHAT_DRAG_MIME] })).toBe(true)
    expect(hasChatDrag({ types: [CATE_FILE_MIME] })).toBe(false)
    expect(hasChatDrag(null)).toBe(false)
  })

  it('returns null for absent, malformed, or invalid payloads', () => {
    expect(readChatDrag(transfer())).toBeNull()
    expect(readChatDrag(transfer({ [CHAT_DRAG_MIME]: '{broken' }))).toBeNull()
    expect(readChatDrag(transfer({ [CHAT_DRAG_MIME]: JSON.stringify({ rootPath: '/r' }) }))).toBeNull()
    expect(readChatDrag(transfer({ [CHAT_DRAG_MIME]: JSON.stringify({ chatId: 'c1' }) }))).toBeNull()
  })
})

describe('Thing drag payload', () => {
  const carrier = () => {
    const data = new Map<string, string>()
    return { setData: (mime: string, value: string) => { data.set(mime, value) }, getData: (mime: string) => data.get(mime) ?? '' }
  }

  it('carries an item with its extension, and an artifact without one', () => {
    const transfer = carrier()
    writeThingDrag(transfer, { kind: 'item', id: 'itm_8f2a1c', name: 'Q4 planning', extensionId: 'sticky-notes' })
    expect(readThingDrag(transfer)).toStrictEqual({ kind: 'item', id: 'itm_8f2a1c', name: 'Q4 planning', extensionId: 'sticky-notes' })
    const other = carrier()
    writeThingDrag(other, { kind: 'artifact', id: 'art_1a2b3c', name: 'Vendor comparison', extensionId: 'ignored' })
    expect(readThingDrag(other)).toStrictEqual({ kind: 'artifact', id: 'art_1a2b3c', name: 'Vendor comparison' })
  })

  it('is nothing for a plain file drag, a malformed payload, an unknown kind, or an item with no extension', () => {
    const empty = carrier()
    expect(readThingDrag(empty)).toBeNull()
    for (const raw of ['{', '[]', JSON.stringify({ kind: 'file', id: 'x' }), JSON.stringify({ kind: 'item', id: 'itm_1' }), JSON.stringify({ kind: 'artifact', id: '' })]) {
      const transfer = carrier()
      transfer.setData(THING_DRAG_MIME, raw)
      expect(readThingDrag(transfer), raw).toBeNull()
    }
  })
})
