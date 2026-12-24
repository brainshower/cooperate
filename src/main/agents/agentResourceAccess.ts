import { cliPermissionForRequest } from '../../shared/cliPermissions'
import type { BoardOperation } from '../../shared/boards'
import type { MapOperation } from '../../shared/maps'
import type { ArtifactOperation } from '../../shared/artifacts'
import { ARTIFACT_ACCESS, BOARD_ACCESS, MAP_ACCESS, commandTableAccess } from './pauseStore'
export function resourceAccess(method: string, args: unknown): 'read' | 'write' {
  if (method.startsWith('cate.board.')) return BOARD_ACCESS[method.slice(11) as BoardOperation] ?? 'write'
  if (method.startsWith('cate.map.')) return MAP_ACCESS[method.slice(9) as MapOperation] ?? 'write'
  if (method.startsWith('cate.artifact.')) return ARTIFACT_ACCESS[method.slice('cate.artifact.'.length) as ArtifactOperation] ?? 'write'
  const tableAccess = commandTableAccess(method)
  if (tableAccess) return tableAccess
  return cliPermissionForRequest(method, args)?.access === 'Read' ? 'read' : 'write'
}
