import type { WorkspaceFileAccess } from '../runtime/withFileAccess'
import { parseLocator } from '../../shared/runtimeLocator'
import { agentHistory } from './agentHistoryRuntime'
import { replaySkillLines } from './agentSkillRecording'

const hydrated = new Map<string, string>()
const pending = new Map<string, Promise<void>>()

/** Brings an agent's skills up to date with its saved conversation, without starting or prompting Pi.
 *  How far the conversation was read is kept with the skills, so only what was added since is read
 *  again: conversations only grow. One that was replaced by a shorter one is read whole. */
export function hydrateAgentSkills(actorId: string, sessionFile: string, access: WorkspaceFileAccess): Promise<void> {
  const key = JSON.stringify([actorId, sessionFile])
  if (hydrated.get(actorId) === sessionFile) return Promise.resolve()
  const current = pending.get(key)
  if (current) return current
  const operation = (async () => {
    try {
      const { readSessionFrom, sessionRange } = await import('../../agent/main/sessionTail')
      const read = sessionRange(sessionFile, access)
      const before = agentHistory.get(actorId)
      const kept = before.skillsRead?.file === sessionFile ? before.skillsRead : undefined
      const { size } = await read(0, 0)
      const since = kept && kept.end <= size ? kept : undefined
      const { lines, end } = await readSessionFrom(read, since?.end ?? 0)
      const { cwd, settled } = replaySkillLines(lines.map(line => line.text), {
        runtimeId: parseLocator(sessionFile).runtimeId, cwd: since?.cwd, previous: since ? before.skills : undefined,
        record: entry => agentHistory.skill(actorId, entry),
      })
      // A skill read whose answer isn't written yet is looked at again from its call.
      agentHistory.skillsRead(actorId, { file: sessionFile, end: settled < lines.length ? lines[settled].at : end, cwd })
      hydrated.set(actorId, sessionFile)
    } catch { /* Missing/unavailable transcripts remain retryable; never erase saved usage. */ }
  })().finally(() => pending.delete(key))
  pending.set(key, operation)
  return operation
}
