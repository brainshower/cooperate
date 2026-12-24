import { useState } from 'react'
import { ArrowUpRight } from '@phosphor-icons/react'
import { activityResult } from '../../shared/agentActivity'
import { openArtifact } from '../../renderer/artifacts/openArtifact'
import { revealPanel } from '../../renderer/lib/workspace/panelReveal'
import { goToCanvasTarget, openActivityFile, useActivityContext } from './activityNavigation'
import { ToolCard } from './ChatToolCard'
import { useT } from '../../renderer/i18n'
import type { ToolMessage } from './codingStore'

/** A persisted, user-clickable way back to a successfully shown target. */
export function ShowTargetCard({ msg, shimmer }: { msg: ToolMessage; shimmer?: boolean }) {
  const context = useActivityContext()
  const t = useT()
  const [failed, setFailed] = useState(false)
  const args = activityResult(msg.args), result = activityResult(msg.result)
  const target = activityResult(result.target)
  const kind = target.kind ?? args.kind, id = target.id ?? args.id, itemId = target.itemId ?? args.itemId
  if (msg.status !== 'success' || result.targetShown !== true || !context || typeof id !== 'string'
    || !['board', 'map', 'panel', 'file', 'artifact'].includes(String(kind))) return <ToolCard msg={msg} shimmer={shimmer} />
  const show = async () => {
    setFailed(false)
    try {
      if (kind === 'board' || kind === 'map') {
        if (kind === 'board') {
          const state = await window.electronAPI.boardState({ workspaceId: context.workspaceId, boardId: id })
          const board = state.boards.find(value => value.board.id === id)
          if (!board || (typeof itemId === 'string' && ![...board.columns.flatMap(column => column.cards), ...board.archived].some(card => card.id === itemId))) throw new Error('gone')
          await goToCanvasTarget(context, { kind, id, attention: true, ...(typeof itemId === 'string' ? { cardId: itemId } : {}) })
        } else {
          const state = await window.electronAPI.mapState({ workspaceId: context.workspaceId, mapId: id })
          const map = state.maps[id]
          if (!map || (typeof itemId === 'string' && !map.nodes.some(node => node.id === itemId))) throw new Error('gone')
          await goToCanvasTarget(context, { kind, id, attention: true, ...(typeof itemId === 'string' ? { nodeId: itemId } : {}) })
        }
      } else if (kind === 'panel') {
        if (!(await revealPanel(context.workspaceId, id, { retry: true }))) throw new Error('gone')
      } else if (kind === 'artifact') {
        const view = await window.electronAPI.artifactView({ workspaceId: context.workspaceId, artifactId: id })
        if (!view?.ok || !(await openArtifact(context.workspaceId, id, context.sourcePanelId))) throw new Error('gone')
      } else await openActivityFile(context, id)
    } catch { setFailed(true) }
  }
  return <button type="button" data-show-target-link onClick={() => { void show() }}
    className="inline-flex items-center gap-2 self-start rounded-lg border border-strong bg-surface-1 px-3 py-2 text-left text-xs text-primary hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]">
    {failed ? t('extensions:itemLink.recordUnavailable') : t('extensions:itemLink.showAgain')} <ArrowUpRight size={13} aria-hidden />
  </button>
}
