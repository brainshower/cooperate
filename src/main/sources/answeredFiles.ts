import type { Interrupt } from '../../shared/types'
import type { KnownExtension } from '../extensionData/types'
import type { McpSelection } from '../../shared/extensionData'
import { SourceError } from './fileSafety'

/** Recover the access and mode from the user's recorded answer. An agent supplies source IDs and paths only. */
export function answeredFiles(records: Interrupt[], workspaceId: string, actorId: string, extension: KnownExtension, selection: unknown) {
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw new SourceError('invalid-input', { key: 'sources:answers.provideFiles' })
  const questions = records.filter(r => r.workspaceId === workspaceId && r.actor.id === actorId && r.source === 'ask_user' &&
    r.state === 'answered' && r.resolution === 'accept').sort((a, b) => (b.resolvedAt ?? 0) - (a.resolvedAt ?? 0))
  return Object.entries(selection).map(([id, path]) => {
    const source = extension.declaration.sources?.[id]
    if (source?.kind === 'mcp') {
      if (!path || typeof path !== 'object' || Array.isArray(path)) throw new SourceError('invalid-input',{ key: 'sources:answers.provideServer' })
      const supplied = path as Partial<McpSelection>
      for (const record of questions) {
        if (!('questions' in record.payload)) continue
        const i = record.payload.questions.findIndex(q => q.serverSource?.sourceId === id && q.serverSource.title === source.title && q.serverSource.extensionTitle === extension.name)
        if (i < 0) continue
        const answer = record.answer?.choices?.[i]?.[0]
        if (!answer) break
        let selected: McpSelection
        try { selected = JSON.parse(answer) } catch { break }
        if (selected.serverId === supplied.serverId && selected.dataset === supplied.dataset) return {id, selection:selected} as const
        break
      }
      throw new SourceError('approval-required', { key: 'sources:answers.askServer', params: { title: source.title } })
    }
    if (!source || typeof path !== 'string') throw new SourceError('invalid-input', { key: 'sources:answers.unknownSource', params: { id } })
    for (const record of questions) {
      if (!('questions' in record.payload)) continue
      const i = record.payload.questions.findIndex(q => q.file?.title === source.title && [extension.name, extension.declaration.name].includes(q.file.extensionTitle))
      if (i < 0) continue
      const [chosen, access, mode] = record.answer?.choices?.[i] ?? []
      if (chosen === path && (access === 'read' || access === 'read-write') && (mode === 'open' || mode === 'create')) return { id, path, access, create: mode === 'create' } as const
      break
    }
    throw new SourceError('approval-required', { key: 'sources:answers.askFile', params: { title: source.title } })
  })
}
