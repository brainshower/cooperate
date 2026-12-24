import type { RendererMessage } from '../sessionFiles'
import { activityResult } from '../../../shared/agentActivity'

export function touches(messages: RendererMessage[]) {
  return messages.flatMap(message => {
    if (message.type !== 'tool' || message.status !== 'success' || !/^(board|map)_/.test(message.name)) return []
    const args = message.args as Record<string, unknown> | undefined
    const kind = message.name.startsWith('board_') ? 'board' : 'map'
    const result = activityResult(message.result)
    const created = activityResult(result[kind])
    const ref = message.name.endsWith('_create') ? created.id ?? result.id ?? args?.name
      : args?.card ?? args?.map ?? args?.board
    if (typeof ref !== 'string') return []
    return [{ ref, wrote: !/_(read|changes|list|history|search|get|show)$/.test(message.name) }]
  })
}
