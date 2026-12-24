// PPTX Presentations — the deck PDF record (REQ-010). Test Plan §4.2.7.
import { describe, expect, it } from 'vitest'
import { readRecords, upsertRecord, withRecords, RECORD_FILE, type PdfRecord } from './pdfRecords'
import { memoryFiles } from './deckFilesInMemory'

const ROOT = '/ws'
const record = (pdfPath: string, deckPath = 'd.pptx'): PdfRecord => ({ deckPath, pdfPath, hidden: false, pages: [{ page: 1, slide: 1 }], writtenAt: '2026-11-17T00:00:00Z', sha256: 'x' })
const present = (...paths: string[]) => Object.fromEntries(paths.map(p => [`${ROOT}/${p}`, new Uint8Array([1])]))

describe('deck PDF record (REQ-010)', () => {
  it('T-U-050 adds a record and replaces the one for the same PDF', async () => {
    const files = memoryFiles(present('d.pptx', 'd.pdf'))
    await upsertRecord(files, ROOT, record('d.pdf'))
    await upsertRecord(files, ROOT, { ...record('d.pdf'), hidden: true })
    const records = await readRecords(files, ROOT)
    expect(records).toHaveLength(1)
    expect(records[0]!.hidden).toBe(true)
  })

  it('T-U-053 drops records whose deck or PDF is gone', async () => {
    const files = memoryFiles(present('d.pptx', 'a.pdf', 'b.pdf'))
    await upsertRecord(files, ROOT, record('a.pdf'))
    await upsertRecord(files, ROOT, record('b.pdf'))
    files.data.delete(`${ROOT}/b.pdf`)
    expect((await readRecords(files, ROOT)).map(r => r.pdfPath)).toStrictEqual(['a.pdf'])
    files.data.delete(`${ROOT}/d.pptx`)
    await expect(readRecords(files, ROOT)).resolves.toStrictEqual([])
  })

  it('T-U-055 a missing or corrupt record file reads as empty and is rewritten', async () => {
    const files = memoryFiles({ ...present('d.pptx', 'd.pdf'), [`${ROOT}/${RECORD_FILE}`]: new TextEncoder().encode('{not json') })
    await expect(readRecords(files, ROOT)).resolves.toStrictEqual([])
    await upsertRecord(files, ROOT, record('d.pdf'))
    expect(JSON.parse(new TextDecoder().decode(files.data.get(`${ROOT}/${RECORD_FILE}`))).records).toHaveLength(1)
    await expect(readRecords(memoryFiles(), ROOT)).resolves.toStrictEqual([])
  })

  it('T-U-056 concurrent updates in one workspace are all kept', async () => {
    const files = memoryFiles(present('d.pptx', 'a.pdf', 'b.pdf', 'c.pdf'))
    await Promise.all(['a.pdf', 'b.pdf', 'c.pdf'].map(pdf => withRecords(ROOT, () => upsertRecord(files, ROOT, record(pdf)))))
    expect((await readRecords(files, ROOT)).map(r => r.pdfPath).sort()).toStrictEqual(['a.pdf', 'b.pdf', 'c.pdf'])
  })
})
