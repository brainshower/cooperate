import { useAppStore } from '../../stores/appStore'

export function toggleEditorOutline(workspaceId: string, editorPanelId: string) {
  const app = useAppStore.getState()
  const editor = app.getWorkspace(workspaceId)?.panels[editorPanelId]
  if (editor?.type === 'editor') app.setEditorOutline(workspaceId, editorPanelId, { outlineOpen: !editor.outlineOpen })
}
