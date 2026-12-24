// =============================================================================
// Open-it-with hints (Smart Agent Replies).
//
// One line per pasted capture naming the exact tool call that opens the item,
// so Pi can read the rest of it without guessing ids. Pure: derived from the
// capture alone. Access and "closed" notes depend on live state and are added
// by the renderer.
// =============================================================================

import { focusOf, type ContextEnvelope, type ContextLevel } from './contextCapture'

const call = (tool: string, args?: Record<string, unknown>): string => (args ? `${tool} ${JSON.stringify(args)}` : `${tool} {}`)
const level = (envelope: ContextEnvelope, kind: ContextLevel['kind']): ContextLevel | undefined =>
  envelope.path.find((candidate) => candidate.kind === kind)

/** The calls that open this capture's item, or null when no tool can. */
export function openWith(envelope: ContextEnvelope): string | null {
  const panel = envelope.rendering.panel
  const focus = focusOf(envelope)
  switch (panel?.type) {
    case 'kanban': {
      const card = level(envelope, 'card')
      if (card?.id) return call('board_read', { card: card.id }) + (focus.kind === 'comment' && focus.index !== undefined ? ` (comment ${focus.index + 1})` : '')
      const board = level(envelope, 'board')
      return board?.id ? call('board_show', { board: board.id }) : null
    }
    case 'map': {
      const map = level(envelope, 'map')
      const nodes = envelope.path.filter((candidate) => candidate.kind === 'node')
      const node = nodes[nodes.length - 1]
      if (!map?.id) return null
      return node?.id ? call('map_read', { map: map.id, id: node.id }) : call('map_read', { map: map.id })
    }
    case 'browser':
      return call('browser_read', { panelId: panel.id })
    case 'editor': {
      const file = level(envelope, 'file')
      if (!file?.id) return null
      const range = level(envelope, 'selection')?.range
      return range ? call('read', { path: file.id, offset: range.startLine, limit: range.endLine - range.startLine + 1 }) : call('read', { path: file.id })
    }
    case 'terminal':
      return `${call('terminal_select', { panelId: panel.id })} then ${call('terminal_read')} (read only)`
    case 'cateAgent': {
      const session = level(envelope, 'session')
      return call('read_panel_messages', session?.id ? { panelId: panel.id, chatId: session.id } : { panelId: panel.id })
    }
    case 'document': {
      const file = level(envelope, 'file')
      if (!file?.id) return null
      const page = level(envelope, 'page')?.detail?.page
      return `${call('workspace_outline', { path: file.id })} then workspace_read that file's ${typeof page === 'number' ? `page ${page}` : 'section'}`
    }
    case 'search': {
      const search = level(envelope, 'search')
      const file = level(envelope, 'file')
      if (file?.id) return call('workspace_read', { path: file.id })
      return search ? call('workspace_search', { query: search.label }) : null
    }
    default:
      return null
  }
}

/** The kinds whose item lives only in its panel: gone when the panel closes. */
export function livesInPanel(envelope: ContextEnvelope): boolean {
  const type = envelope.rendering.panel?.type
  return type === 'browser' || type === 'terminal' || type === 'cateAgent' || type === 'search' || type === 'canvas' || type === 'extension'
}
