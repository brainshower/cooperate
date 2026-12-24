// Default titles the app assigns before the user names something. A default is
// generated from the resources when the record is created and stored as plain
// text; from then on it is the user's data and is never translated again.
// Whether a name is still the placeholder is a stored marker, not its wording.

import { t } from './i18n'

/** The placeholder's wording before the `nameIsDefault` marker existed. Only
 *  for records saved without the marker; never use it to produce a name. */
export const LEGACY_DEFAULT_WORKSPACE_NAME = 'Workspace'

/** The name given to a workspace the user has not named. */
export function defaultWorkspaceName(): string {
  return t('common:defaults.workspaceName')
}

/** True while the workspace still carries the placeholder name. Records saved
 *  before the marker existed are recognised by the legacy wording. */
export function isDefaultWorkspaceName(
  workspace: { name?: string | null; nameIsDefault?: boolean } | undefined | null,
): boolean {
  if (!workspace) return false
  return workspace.nameIsDefault ?? workspace.name === LEGACY_DEFAULT_WORKSPACE_NAME
}

/** The title of an editor with no file, before the `titleIsDefault` marker
 *  existed. Only for panels saved without the marker. */
export const LEGACY_UNTITLED_PANEL_TITLE = 'Untitled'

/** True while the panel still carries the default title it was created with.
 *  `title` is the title without its unsaved-changes mark. */
export function isDefaultPanelTitle(panel: { titleIsDefault?: boolean } | undefined | null, title: string | undefined): boolean {
  return panel?.titleIsDefault ?? title === LEGACY_UNTITLED_PANEL_TITLE
}
