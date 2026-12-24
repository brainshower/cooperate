import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sync as atomicWrite } from 'write-file-atomic'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { SourceError } from './fileSafety'
import { forChecking } from './parsedSources'
import { observeSourcePath } from './folderObservation'
import type { SourceActionWorkspace } from './snapshots'

export interface PositionReport { fingerprint: string; rows: Array<number|string> }

function pathFor(workspace: SourceActionWorkspace, extension: string, source: string, contract: string) {
  const binding = workspace.bindings[source]
  const scope = [workspace.itemId, extension, source, binding.entryId, binding.path, contract]
  const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  return join(workspace.workspaceRoot, PROJECT_DIR, 'sources', 'checked-rows', key + '.json')
}

/** Bind the problem positions actually delivered to a caller to the bytes checked.
 * Collection remains cheap on healthy sources. If there are problem positions,
 * check again bracketed by byte fingerprints before publishing a report. */
export async function checkPositions<T extends {problem:string;id?:unknown}>(path: string, check: ()=>T[]|Promise<T[]>) {
  let problems = await check()
  const positions = (rows: T[]) => Array.from(new Set(rows.flatMap(problem => {
    const row = 'row' in problem ? problem.row : undefined
    if (typeof row !== 'string' && typeof row !== 'number') return []
    const missing = problem.id == null || (typeof problem.id === 'string' && !problem.id.trim())
    return missing || problem.problem === 'used by more than one record' || problem.problem === 'used by more than one row'
      ? [row] : []
  })))
  if (!positions(problems).length) return {problems, report:undefined}
  const before = observeSourcePath(path).fp
  problems = await forChecking(check)
  if (observeSourcePath(path).fp !== before) throw new SourceError('changed-since', { key: 'sources:positions.changedWhileChecking' })
  return {problems, report:{fingerprint:before, rows:positions(problems)}}
}

export function rememberPositions(workspace:SourceActionWorkspace, extension:string, source:string, contract:string, report?:PositionReport) {
  const path = pathFor(workspace,extension,source,contract)
  if (!report?.rows.length) {
    if (existsSync(path)) rmSync(path)
    return
  }
  mkdirSync(dirname(path), {recursive:true,mode:0o700})
  atomicWrite(path, JSON.stringify(report),{mode:0o600,fsync:true})
}

export function requirePositions(workspace:SourceActionWorkspace, extension:string, source:string, contract:string,
  currentPath:string, positions:unknown[], sameAction?:PositionReport) {
  let report = sameAction
  if (!report) {
    try { report = JSON.parse(readFileSync(pathFor(workspace,extension,source,contract),'utf8')) as PositionReport }
    catch(error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  if (!report || !Array.isArray(report.rows) || !/^[a-f0-9]{64}$/.test(report.fingerprint))
    throw new SourceError('invalid-plan',{ key: 'sources:positions.onlyReported' })
  if (observeSourcePath(currentPath).fp !== report.fingerprint)
    throw new SourceError('changed-since',{ key: 'sources:positions.changedSinceReported' })
  if (positions.some(row=>!report.rows.some(checked=>checked===row)))
    throw new SourceError('invalid-plan',{ key: 'sources:positions.notReported' })
}
