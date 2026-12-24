// idDigest — the on-disk name for an ID: the lowercase sha256 hex of the full ID
// NO-TRACE: Public Repository Plan decisions 1 and 12 set this name; the renames project has no Test Plan cases.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { idDigest } from './idDigest'

describe(idDigest, () => {
  it('is the lowercase sha256 hex of the whole ID, read as UTF-8', () => {
    const id = 'agent:/Users/someone/Projects/Notes:direct:7f3a'
    expect(idDigest(id)).toBe(createHash('sha256').update(id, 'utf8').digest('hex'))
    expect(idDigest(id)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('gives IDs that differ only in case or punctuation different names', () => {
    expect(idDigest('skills/Note-Taker')).not.toBe(idDigest('skills/note-taker'))
    expect(idDigest('skills/note taker')).not.toBe(idDigest('skills/note_taker'))
  })

  it('names non-ASCII IDs by their UTF-8 bytes', () => {
    expect(idDigest('é')).toBe(createHash('sha256').update(Buffer.from([0xc3, 0xa9])).digest('hex'))
  })
})
