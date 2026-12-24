import { refusal, type InstalledExtension } from '../../shared/extensionData'
import { englishT } from '../../shared/i18n'

export function extensionHistory(extension: InstalledExtension, input: { cursor?: unknown; limit?: unknown }) {
  const limit = input.limit === undefined ? 10 : input.limit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    return refusal('bad-args', englishT('extensions:history.invalidLimit'))
  }
  const cursor = input.cursor
  const before = typeof cursor === 'string' && /^[1-9]\d*$/.test(cursor) ? Number(cursor) : NaN
  if (cursor !== undefined && !Number.isSafeInteger(before)) {
    return refusal('bad-args', englishT('extensions:history.invalidCursor'))
  }

  const recorded = extension.history.flatMap(({ version, installedAt, notes }) =>
    installedAt ? [{ version, installedAt, notes: notes ?? [] }] : [],
  ).sort((a, b) => b.version - a.version)
  const page = (cursor === undefined ? recorded : recorded.filter(entry => entry.version < before)).slice(0, limit + 1)
  const entries = page.slice(0, limit)
  return {
    extension: extension.id,
    currentVersion: extension.version,
    firstRecordedVersion: recorded.at(-1)?.version ?? null,
    archiveReview: recorded.length >= 100,
    entries,
    ...(page.length > limit && { next: String(entries.at(-1)!.version) }),
  }
}
