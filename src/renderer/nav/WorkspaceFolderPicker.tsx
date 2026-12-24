// =============================================================================
// Keep in workspace… / Move… on a joined screen (REQ-036 AC2; Build Spec C-41's
// Keep / Move form): CoOperate's folder browser over the joined workspace's own
// folders, read through the server like the Files tree. It starts where the
// local dialog does (an artifact in `artifacts/`, an item at the workspace's
// top), can't go above the workspace, and answers the chosen folder relative to
// the workspace, which the server moves the thing into. Every Keep / Move (the
// Files menu, the Artifacts list, the artifact viewer, an item's panel) asks
// `pickJoinedFolder` (lib/workspace/keepFolder.ts); this host shows the browser
// in each window and tells keepFolder which workspaces are joined.
// =============================================================================

import { createPortal } from 'react-dom'
import { isLocalLocator } from '../../shared/runtimeLocator'
import { useAppStore } from '../stores/appStore'
import { isJoinedRecord } from '../lib/workspace/joinedRecord'
import { watchingOnly } from '../lib/workspace/workspaceControl'
import { registerJoinedWorkspaces, relativeFolder, useKeepFolderRequest } from '../lib/workspace/keepFolder'
import { BACKDROP, CARD_SURFACE } from '../ui/Modal'
import { ServerFolderBrowser, type FolderSource } from '../chooser/ServerFolderBrowser'

/** The workspace when it is a server's this screen joined: Keep / Move choose in the browser. */
export function joinedWorkspace(workspaceId: string): { rootPath: string; name: string } | null {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)
  if (!workspace?.rootPath || isLocalLocator(workspace.rootPath) || !isJoinedRecord(workspace)) return null
  return { rootPath: workspace.rootPath, name: workspace.name }
}

registerJoinedWorkspaces(joinedWorkspace)

/** Whether Keep / Move can be offered for the workspace's things: a folder can be chosen
 *  (this computer's, or a joined workspace's through the browser) and this screen isn't
 *  only watching (REQ-036 AC1, AC5). */
export function keepOffered(workspaceId: string): boolean {
  const workspace = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)
  // Not (yet) known here: offered, as before; the action itself says what went wrong.
  if (!workspace?.rootPath) return true
  if (watchingOnly(workspace.rootPath)) return false
  return isLocalLocator(workspace.rootPath) || isJoinedRecord(workspace)
}

/** Shows the browser while a Keep / Move asks for a folder; render once per window. */
export function WorkspaceFolderPickerHost() {
  const request = useKeepFolderRequest(state => state.request)
  if (!request) return null
  const answer = (folder: string | null) => {
    useKeepFolderRequest.setState({ request: null })
    request.resolve(folder)
  }
  return (
    <WorkspaceFolderPicker
      source={request.source}
      workspaceName={request.workspaceName}
      server={request.server}
      onChoose={answer}
      onCancel={() => answer(null)}
    />
  )
}

/** The browser as a card over the window, like the chooser mid-session. */
export function WorkspaceFolderPicker({
  source,
  workspaceName,
  server,
  onChoose,
  onCancel,
}: {
  source: FolderSource
  workspaceName: string
  server: string
  /** The folder chosen, relative to the workspace. */
  onChoose: (folder: string) => void
  onCancel: () => void
}) {
  const top = (document.querySelector('.titlebar-drag')?.getBoundingClientRect().bottom ?? 0) + 40
  return createPortal(
    <div data-browser-occluder className={`fixed inset-0 z-[100000] flex justify-center ${BACKDROP}`} onClick={onCancel}>
      <div
        data-workspace-folder-picker
        role="dialog"
        aria-modal="true"
        className={`chooser-card absolute flex max-h-[calc(100vh-80px)] w-[562px] max-w-[calc(100vw-16px)] flex-col overflow-y-auto overflow-x-hidden ${CARD_SURFACE}`}
        style={{ top }}
        onClick={event => event.stopPropagation()}
      >
        <ServerFolderBrowser
          source={source}
          root={{ path: '/', label: workspaceName }}
          server={server}
          keepForm
          onChoose={folder => onChoose(relativeFolder(folder.path))}
          onCancel={onCancel}
        />
      </div>
    </div>,
    document.body,
  )
}
