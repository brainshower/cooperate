import { englishT } from '../../../shared/i18n'
import { useAppStore } from '../../stores/appStore'
import { editorSelectionReaders } from '../readers'
import { contributeEditor, fileLevel } from './editor'
import { defineContributor } from './contributor'

function boundEditor(panel: { sourceEditorPanelId?: string }, workspaceId: string) {
  if (!panel.sourceEditorPanelId) return undefined
  return useAppStore.getState().workspaces
    .find((workspace) => workspace.id === workspaceId)
    ?.panels[panel.sourceEditorPanelId]
}

export const outlineContributor = defineContributor({
  kind: 'file',
  identity: (panel) => fileLevel(null, panel.title),
  fallbackId: () => null,
  deepen: (panel, ctx) => {
    const editor = boundEditor(panel, ctx.workspaceId)
    const read = panel.sourceEditorPanelId
      ? editorSelectionReaders.read(panel.sourceEditorPanelId)
      : undefined
    if (!read) throw new Error(englishT('context:outlineCapture.readerUnavailable'))
    // The Outline host does not contain the editor preview. Passing it would
    // make contributeEditor's containment guard discard a valid selection;
    // rangeWithin already scopes the selection to the preview container.
    return contributeEditor(
      read,
      editor?.title ?? panel.title,
      ctx.selection,
      null,
      read?.mode ?? (editor?.markdownPreview ? 'preview' : 'source'),
      editor?.filePath ?? null,
    )
  },
})
