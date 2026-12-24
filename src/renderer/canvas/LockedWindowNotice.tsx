import React from 'react'
import { collectPanelIds } from '../../shared/collectPanelIds'
import { lockedConflict, restingRect } from '../../shared/canvasGeometry'
import { t } from '../../shared/i18n'
import { useCanvasStoreApi, useCanvasStoreContext } from '../stores/CanvasStoreContext'
import { useAppStore } from '../stores/appStore'
import { boundsOf, focusFraming } from '../stores/canvas/focusFraming'

export function LockedWindowNotice() {
  const api = useCanvasStoreApi()
  const conflict = useCanvasStoreContext(s => lockedConflict(s.nodes), (a, b) => a?.[0] === b?.[0] && a?.[1] === b?.[1])
  const panels = useAppStore(s => s.workspaces.find(w => w.id === s.selectedWorkspaceId)?.panels)
  if (!conflict) return null
  const titles = conflict.map(n => panels?.[collectPanelIds(n.dockLayout)[0]]?.title || n.id)
  const names = titles[0] === titles[1]
    ? conflict.map(node => titles[0] + ' (' + node.id.slice(-6) + ')')
    : titles
  function frame() {
    const state = api.getState()
    const pair = lockedConflict(state.nodes)
    if (!pair) return
    const target = focusFraming(boundsOf(pair.map(restingRect))!, state.containerSize)
    state.setZoomAndOffset(target.zoom, target.offset)
  }
  return (
    <div role="status" data-locked-conflict onMouseDown={e => e.stopPropagation()}
      style={{
        position: 'absolute', bottom: 16, left: '50%', transform: 'translateX(-50%)',
        maxWidth: '95%', width: 'max-content', padding: '10px 15px', borderRadius: 10,
        color: 'var(--text-primary)', background: 'var(--surface-2)', zIndex: 1000,
        display: 'flex', alignItems: 'center', gap: 12, fontSize: 14,
      }}>
      <span style={{ overflowWrap: 'anywhere' }}>{t('canvas:lockedOverlap', { first: names[0], second: names[1] })}</span>
      <button type="button" onClick={frame} style={{ color: 'var(--link)', flexShrink: 0 }}>
        {t('canvas:showConflicts')}
      </button>
    </div>
  )
}
