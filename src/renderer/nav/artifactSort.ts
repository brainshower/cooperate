// How the Navigator's Artifacts section orders its rows (REQ-026): by date
// updated (the default, newest first), date created, or name. Names compare
// without regard to case, in the user's language; equal names fall back to
// date updated, newest first.
import type { ArtifactSummary } from '../../shared/artifacts'
import type { ArtifactSort } from '../../shared/navSidebar'

type Sortable = Pick<ArtifactSummary, 'id' | 'label' | 'createdAt' | 'updatedAt'>

const newestUpdated = (a: Sortable, b: Sortable) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)

export function sortArtifacts<T extends Sortable>(artifacts: readonly T[], sort: ArtifactSort, locale?: string): T[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true })
  return [...artifacts].sort((a, b) => {
    if (sort.by === 'name') return sign * collator.compare(a.label, b.label) || newestUpdated(a, b)
    const field = sort.by === 'created' ? 'createdAt' : 'updatedAt'
    return sign * a[field].localeCompare(b[field]) || newestUpdated(a, b)
  })
}

/** Choosing another field starts in its natural direction: newest first for a
 *  date, A to Z for a name. Choosing the same one keeps the direction. */
export function withSortField(sort: ArtifactSort, by: ArtifactSort['by']): ArtifactSort {
  if (by === sort.by) return sort
  return { by, dir: by === 'name' ? 'asc' : 'desc' }
}
