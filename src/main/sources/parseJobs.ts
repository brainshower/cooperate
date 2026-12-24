// What the parse worker (sourceParseWorker.ts) is asked to do, and does: parse one connected source
// as its engine's own read would, and send back what it parsed with the fingerprint of those bytes.
// Nothing here needs Electron or the log, so the worker can load it. parseWorker.ts asks.
import { extname } from 'node:path'
import { formulaCells, formulaKey } from './engines/spreadsheet/formulaResults'
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { openFileSource } from './formats'
import { withSeenLog } from './parsedSources'

export interface ParseJob { path: string; source: FileSourceDeclaration; contract: Record<string, unknown> }
type Summary = { key: string; fp: string; value: { records?: unknown[]; rows?: unknown[] } }
type Parsed = { key: string; fp: string; value: unknown; weight: number }
export type ParseReply = { ok: true; parsed: Parsed[]; seen: Awaited<ReturnType<typeof withSeenLog>>['seen'] } | { ok: false }
/** A workbook's formula results are shown with its rows, so they are worked out with them. */
export const withFormulas = (job: ParseJob) => job.source.kind === 'spreadsheet' && extname(job.path).toLowerCase() === '.xlsx'

/** Only the engines CoOperate ships: a custom connector or a document parser runs in its sandbox. */
export const parsesInWorker = (source: FileSourceDeclaration) =>
  !source.connector && (source.kind === 'spreadsheet' || source.kind === 'markdown-folder')

/** In the worker: parse one source, as its engine's own read would. */
export async function parseSourceJob(job: ParseJob): Promise<ParseReply> {
  try {
    const engine = openFileSource(job.path, job.source, job.contract) as unknown as { summary?: () => Summary | Promise<Summary> }
    if (!engine.summary) return { ok: false }
    const summarize = engine.summary.bind(engine)
    const { result, seen } = await withSeenLog(async () => {
      const { key, fp, value } = await summarize()
      const parsed: Parsed[] = [{ key, fp, value, weight: (value.records ?? value.rows ?? []).length + 1 }]
      if (withFormulas(job)) {
        const formulas = await formulaCells(job.path)
        parsed.push({ key: formulaKey(job.path), fp: formulas.fp, value: formulas.value, weight: formulas.value.length + 1 })
      }
      return parsed
    })
    return { ok: true, parsed: result, seen }
  } catch {
    return { ok: false }
  }
}
