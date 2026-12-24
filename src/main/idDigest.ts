// The on-disk name for an ID that can't be a file name as it is (agent history,
// skill caches): the lowercase sha256 hex of the full ID. The one-time migration
// script of the renames project imports this too, so both name a file the same way.
import { createHash } from 'node:crypto'

export function idDigest(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex')
}
