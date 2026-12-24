// PPTX Presentations REQ-010: which PDFs pptx_pdf made, kept in the workspace's
// .cooperate/pptx/pdfs.json so later edits refresh them and any chat can map a page
// back to its slide. Read and written through the runtime file API.
import nodePath from 'node:path'
import type { DeckFiles } from './deckWrite'
import { PROJECT_DIR } from '../../shared/brandFolders'

export interface PdfRecord {
  deckPath: string // workspace-relative
  pdfPath: string // workspace-relative
  hidden: boolean
  pages: Array<{ page: number; slide: number }>
  writtenAt: string
  sha256: string
}

interface RecordFile { version: 1; records: PdfRecord[] }

export const RECORD_FILE = `${PROJECT_DIR}/pptx/pdfs.json`

function isRecord(value: unknown): value is PdfRecord {
  const r = value as PdfRecord
  return !!r && typeof r.deckPath === 'string' && typeof r.pdfPath === 'string' && typeof r.hidden === 'boolean'
    && Array.isArray(r.pages) && typeof r.sha256 === 'string'
}

/** One queue per workspace root, so concurrent updates are not lost (AC note). */
const queues = new Map<string, Promise<unknown>>()

export function withRecords<T>(root: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(root) ?? Promise.resolve()
  const next = previous.then(work, work)
  const settled = next.catch(() => undefined)
  queues.set(root, settled)
  void settled.then(() => { if (queues.get(root) === settled) queues.delete(root) })
  return next
}

/** All records; a missing or unreadable file reads as empty (AC5). Records whose deck or PDF is gone are dropped (AC3). */
export async function readRecords(files: DeckFiles, root: string): Promise<PdfRecord[]> {
  let parsed: RecordFile | null = null
  try {
    const text = new TextDecoder().decode(await files.readBinary(nodePath.join(root, RECORD_FILE)))
    const json = JSON.parse(text) as RecordFile
    parsed = json && Array.isArray(json.records) ? json : null
  } catch {
    parsed = null
  }
  const records = (parsed?.records ?? []).filter(isRecord)
  const live: PdfRecord[] = []
  for (const record of records) {
    if (await files.exists(nodePath.join(root, record.deckPath)) && await files.exists(nodePath.join(root, record.pdfPath))) live.push(record)
  }
  return live
}

export async function writeRecords(files: DeckFiles, root: string, records: PdfRecord[]): Promise<void> {
  const target = nodePath.join(root, RECORD_FILE)
  await files.mkdir(nodePath.dirname(target))
  const body: RecordFile = { version: 1, records }
  await files.writeBinary(target, new TextEncoder().encode(`${JSON.stringify(body, null, 2)}\n`))
}

/** Add or replace the record for `record.pdfPath` (AC1). */
export async function upsertRecord(files: DeckFiles, root: string, record: PdfRecord): Promise<void> {
  const records = (await readRecords(files, root)).filter(r => r.pdfPath !== record.pdfPath)
  records.push(record)
  await writeRecords(files, root, records)
}

export async function dropRecord(files: DeckFiles, root: string, pdfPath: string): Promise<void> {
  const records = await readRecords(files, root)
  await writeRecords(files, root, records.filter(r => r.pdfPath !== pdfPath))
}
