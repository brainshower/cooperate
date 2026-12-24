// =============================================================================
// The unsaved-edits mark (•) after an editor's title. It says this screen's own
// buffer has unsaved edits, so it is never part of the workspace's shared layout:
// a joined workspace's screens each mark their own editor (Always-On Server Fixes
// REQ-017, DGAP-017). The layout carries the title without it, and a title applied
// from the layout gets this screen's own mark back.
// =============================================================================

import type { PanelState } from '../../../shared/types'

const MARK = /\s•\s*$/

/** The title without the unsaved mark. */
export function withoutDirtyMark(title: string): string {
  return title.replace(MARK, '')
}

/** The title with the unsaved mark, once. */
export function withDirtyMark(title: string): string {
  return `${withoutDirtyMark(title)} •`
}

/** The title an editor shows on this screen: `title` (from anywhere) marked by this
 *  screen's own `isDirty`. Other panels' titles are left as they are. */
export function ownEditorTitle(panel: Pick<PanelState, 'type' | 'isDirty'>, title: string): string {
  if (panel.type !== 'editor') return title
  return panel.isDirty ? withDirtyMark(title) : withoutDirtyMark(title)
}

/** An editor's title as the shared layout holds it: with no unsaved mark. */
export function sharedEditorTitle(panel: Pick<PanelState, 'type'>, title: string): string {
  return panel.type === 'editor' ? withoutDirtyMark(title) : title
}
