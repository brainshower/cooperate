import { createJsonStateFile } from './jsonStateFile'

type Grants = Record<string, Record<string, string>>
const grants = createJsonStateFile<Grants>({
  filename: 'agent-attachment-grants.json',
  defaults: {},
  normalize: value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([, files]) => files && typeof files === 'object' && !Array.isArray(files)).map(([actor, files]) => [actor, Object.fromEntries(Object.entries(files as Record<string, unknown>).filter(([, real]) => typeof real === 'string'))])) as Grants
  },
})

export function attachmentGrants(actorId: string): Record<string, string> {
  return grants.get()[actorId] ?? {}
}

export function saveAttachmentGrants(actorId: string, files: Array<[string, string]>): void {
  const current = grants.get()
  grants.set({ ...current, [actorId]: { ...current[actorId], ...Object.fromEntries(files) } })
  grants.flushPendingWritesSync()
}

/** Every agent's granted files (the agent's id → the files it may read). */
export function allAttachmentGrants(): Record<string, string[]> {
  return Object.fromEntries(Object.entries(grants.get()).map(([actor, files]) => [actor, Object.keys(files)]))
}

/** Takes the agent's access to `file` away; nothing when it had none. */
export function removeAttachmentGrant(actorId: string, file: string): void {
  const current = grants.get()
  if (!current[actorId] || !(file in current[actorId])) return
  const { [file]: _gone, ...rest } = current[actorId]
  const next = { ...current }
  if (Object.keys(rest).length) next[actorId] = rest
  else delete next[actorId]
  grants.set(next)
  grants.flushPendingWritesSync()
}
