// The Changes section's menus: the header's ⋯ menu and a changed file's
// right-click menu.
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { t } from '../../shared/i18n'

export type ChangesAction =
  | 'pull' | 'push' | 'fetch' | 'refresh'
  | 'stage-all' | 'unstage-all' | 'stash' | 'stash-pop'
  | 'commit-log' | 'worktrees'

export function changesMenuItems(state: { staged: number; unstaged: number }): NativeContextMenuItem[] {
  return [
    { id: 'pull', label: t('workspace:sourceControl.menu.pull') },
    { id: 'push', label: t('workspace:sourceControl.menu.push') },
    { id: 'fetch', label: t('workspace:sourceControl.menu.fetch') },
    { id: 'refresh', label: t('workspace:sourceControl.menu.refresh') },
    { type: 'separator' },
    { id: 'stage-all', label: t('workspace:sourceControl.menu.stageAll'), enabled: state.unstaged > 0 },
    { id: 'unstage-all', label: t('workspace:sourceControl.menu.unstageAll'), enabled: state.staged > 0 },
    { id: 'stash', label: t('workspace:sourceControl.commit.stash'), enabled: state.staged + state.unstaged > 0 },
    { id: 'stash-pop', label: t('workspace:sourceControl.commit.stashPop') },
    { type: 'separator' },
    { id: 'commit-log', label: t('workspace:sourceControl.sections.commitLog') },
    { id: 'worktrees', label: t('workspace:sourceControl.sections.worktrees') },
  ]
}

export type ChangeRowKind = 'staged' | 'changed' | 'untracked'

/** Open, Open changes, Stage or Unstage, and Discard (not for staged rows or
 *  untracked files: unstage first; an untracked file is deleted from Files). */
export function changeRowMenuItems(kind: ChangeRowKind): NativeContextMenuItem[] {
  return [
    { id: 'open', label: t('workspace:sourceControl.menu.open') },
    { id: 'open-changes', label: t('workspace:sourceControl.menu.openChanges') },
    { type: 'separator' },
    kind === 'staged'
      ? { id: 'unstage', label: t('workspace:sourceControl.menu.unstage') }
      : { id: 'stage', label: t('workspace:sourceControl.menu.stage') },
    ...(kind === 'changed' ? [{ id: 'discard', label: t('workspace:sourceControl.menu.discard') }] : []),
  ]
}

/** An artifact's or an extension item's row: Open it (as Files opens it), Show
 *  or Hide contents (the files of it that changed), then what the file rows
 *  offer, for all of its changed files at once. */
export function thingChangeMenuItems(kind: ChangeRowKind, contentsShown: boolean): NativeContextMenuItem[] {
  return [
    { id: 'open', label: t('workspace:sourceControl.menu.open') },
    contentsShown
      ? { id: 'hide-contents', label: t('workspace:sourceControl.menu.hideContents') }
      : { id: 'show-contents', label: t('workspace:sourceControl.menu.showContents') },
    { type: 'separator' },
    kind === 'staged'
      ? { id: 'unstage', label: t('workspace:sourceControl.menu.unstage') }
      : { id: 'stage', label: t('workspace:sourceControl.menu.stage') },
    ...(kind === 'changed' ? [{ id: 'discard', label: t('workspace:sourceControl.menu.discard') }] : []),
  ]
}
