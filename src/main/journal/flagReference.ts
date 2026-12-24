import type { ContextEnvelope } from '../../shared/contextCapture'
import type { JournalInput } from './envelope'

export type FlagReference = Pick<JournalInput, 'actor' | 'ref'>
export type FlagLocation = { panel?: string; chat?: string }

export function validFlagLocation(value: unknown): FlagLocation | undefined {
  if (!value || typeof value !== 'object') return
  const { panel, chat } = value as Record<string, unknown>
  if ((panel !== undefined && typeof panel !== 'string') || (chat !== undefined && typeof chat !== 'string')) return
  return { panel, chat }
}

export function parseFlagReference(value: unknown): FlagReference {
  if (!value || typeof value !== 'object') return {}
  const { actor, ref } = value as FlagReference
  if (typeof actor !== 'string') return {}
  const session = typeof ref?.session === 'string' && ref.session.startsWith('ses_') ? ref.session : undefined
  const entries = Array.isArray(ref?.entries) ? ref.entries.filter(entry => typeof entry === 'string').slice(-10) : undefined
  return { actor, ...(session && { ref: { session, ...(entries?.length && { entries }) } }) }
}

export function flagLocation(envelope: ContextEnvelope): FlagLocation {
  const target = envelope.rendering.panel
  return {
    panel: target?.id,
    chat: target?.type === 'cateAgent' ? envelope.path.find(level => level.kind === 'session')?.id ?? undefined : undefined,
  }
}

export function flagTranscriptReference(transcript: string, fallback?: string): JournalInput['ref'] {
  let session = fallback
  const entries: string[] = []
  for (const line of transcript.split('\n')) {
    if (!line) continue
    try {
      const row = JSON.parse(line)
      if (typeof row?.id !== 'string') continue
      if (row.type === 'session') {
        session = 'ses_' + row.id
        entries.length = 0
      } else if (session) {
        if (entries.length === 10) entries.shift()
        entries.push(row.id)
      }
    } catch { /* Pi may be appending the last line as we read it. */ }
  }
  return session ? { session, ...(entries.length && { entries }) } : undefined
}

export async function withFlagReference(read: () => Promise<FlagReference | undefined>): Promise<FlagReference> {
  let timeout: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      read().then(value => value ?? {}).catch(() => ({})),
      new Promise<FlagReference>(resolve => { timeout = setTimeout(() => resolve({}), 1_500) }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

export async function localFlagReference(workspace: string, location: FlagLocation): Promise<FlagReference> {
  return withFlagReference(async () => {
    const { codingManager } = await import('../../agent/main/codingManager')
    return await codingManager.flagReference(workspace, location)
  })
}
