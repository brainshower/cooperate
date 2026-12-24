// One source-map job, as the worker runs it (journalSourceMapWorker.ts): positions in a bundle,
// or character positions turned into lines through the bundle's text, resolved by its map.
import { lineAndColumn, resolveSourcePositions, type OriginalPosition } from './profileSummary'

export interface ResolveJob { map: string; text?: string; positions?: Array<{ line: number; col: number }>; chars?: number[] }
export interface ResolvedPosition { line: number; col: number; original?: OriginalPosition }

export function runResolveJob(job: ResolveJob): ResolvedPosition[] {
  const positions = job.chars ? job.chars.map(char => lineAndColumn(job.text ?? '', char)) : job.positions ?? []
  const original = resolveSourcePositions(job.map, positions)
  return positions.map((position, i) => ({ ...position, ...(original[i] ? { original: original[i] } : {}) }))
}
