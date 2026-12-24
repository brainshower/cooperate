// PPTX Presentations — guarded writes (REQ-003). Test Plan §4.1.3.
import { describe, expect, it } from 'vitest'
import { freeName, ownerFilePath, sha256, writeGuarded } from './deckWrite'
import { memoryFiles } from './deckFilesInMemory'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('guarded write (REQ-003)', () => {
  it('T-U-011 writes the new bytes through the runtime\'s writeBinary (atomic: temp file, then rename)', async () => {
    const files = memoryFiles({ '/w/d.pptx': bytes('old') })
    await writeGuarded(files, '/w/d.pptx', bytes('new'), { deck: true, expectedHash: sha256(bytes('old')) })
    expect(new TextDecoder().decode(files.data.get('/w/d.pptx'))).toBe('new')
  })

  it('T-U-016 a write that fails (the rename) gives pptx/write-failed, and the original stays intact', async () => {
    const files = memoryFiles({ '/w/d.pptx': bytes('original') })
    files.failWrites = true
    await expect(writeGuarded(files, '/w/d.pptx', bytes('newer'), { deck: true })).rejects.toMatchObject({ code: 'pptx/write-failed' })
    expect(new TextDecoder().decode(files.data.get('/w/d.pptx'))).toBe('original')
  })

  it('T-U-012 refuses when the deck changed since it was read', async () => {
    const files = memoryFiles({ '/w/d.pptx': bytes('changed by someone') })
    await expect(writeGuarded(files, '/w/d.pptx', bytes('mine'), { deck: true, expectedHash: sha256(bytes('as read')) })).rejects.toMatchObject({ code: 'pptx/changed-on-disk' })
    expect(new TextDecoder().decode(files.data.get('/w/d.pptx'))).toBe('changed by someone')
  })

  it('T-U-013 PowerPoint\'s owner file blocks deck writes only', async () => {
    expect(ownerFilePath('/w/Deck.pptx')).toBe('/w/~$Deck.pptx')
    const files = memoryFiles({ '/w/Deck.pptx': bytes('x'), '/w/~$Deck.pptx': bytes('owner') })
    await expect(writeGuarded(files, '/w/Deck.pptx', bytes('y'), { deck: true })).rejects.toMatchObject({ code: 'pptx/open-in-powerpoint' })
    expect(new TextDecoder().decode(files.data.get('/w/Deck.pptx'))).toBe('x')
    await writeGuarded(files, '/w/Deck.pdf', bytes('pdf'), { deck: false })
    expect(files.data.has('/w/Deck.pdf')).toBe(true)
    files.data.delete('/w/~$Deck.pptx')
    await writeGuarded(files, '/w/Deck.pptx', bytes('y'), { deck: true })
    expect(new TextDecoder().decode(files.data.get('/w/Deck.pptx'))).toBe('y')
  })

  it('T-U-015 a new deck may not replace an existing file', async () => {
    const files = memoryFiles({ '/w/d.pptx': bytes('x') })
    await expect(writeGuarded(files, '/w/d.pptx', bytes('y'), { deck: true, mustNotExist: true })).rejects.toMatchObject({ code: 'pptx/exists' })
  })

  it('freeName adds a number and never picks a taken name', async () => {
    const files = memoryFiles({ '/w/d.pdf': bytes('a'), '/w/d 2.pdf': bytes('b') })
    await expect(freeName(files, '/w/d.pdf')).resolves.toBe('/w/d 3.pdf')
    await expect(freeName(files, '/w/d.pdf', p => p === '/w/d.pdf')).resolves.toBe('/w/d.pdf')
  })
})
