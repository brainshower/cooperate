// The Skills controls appear on both screens. Global Settings takes its text from the
// `settings:` namespace and Workspace Configuration from `workspaceConfig:`, so a control
// used on both picks the key for the screen it is on. Both files hold the same sub-keys.

export type SkillsScreen = 'global' | 'workspace'

type SharedSkillsKey =
  | 'errors.unreachable'
  | 'errors.checkFailed'
  | 'errors.applyFailed'
  | 'list.hint'
  | 'list.rescan'
  | 'list.browse'
  | 'list.checking'
  | `folders.${
      | 'title'
      | 'hint'
      | 'intro'
      | 'add'
      | 'pathPlaceholder'
      | 'builtIn'
      | 'notFound'
      | 'remove'
      | 'removeFolder'
      | 'duplicate'}`
  | `row.${
      | 'overriddenByWorkspace'
      | 'overriddenBySameName'
      | 'overridesGlobal'
      | 'manualOnly'
      | 'manualOnlyTooltip'
      | 'notLoading'
      | 'showLess'
      | 'showMore'
      | 'more'
      | 'use'
      | 'reveal'
      | 'open'
      | 'update'
      | 'edit'}`
  | `catalog.${
      | 'loadFailed'
      | 'searchLabel'
      | 'searchPlaceholder'
      | 'refresh'
      | 'done'
      | 'loading'
      | 'noMatch'
      | 'empty'
      | 'added'}`

/** The i18n key for a Skills string on the given screen. */
export function skillsKey<K extends SharedSkillsKey>(screen: SkillsScreen, key: K) {
  return screen === 'workspace'
    ? (`workspaceConfig:skills.${key}` as const)
    : (`settings:ai.skills.${key}` as const)
}

// Short words the catalog shares with other controls. Global Settings keeps its own
// copies; the Workspace screen uses the app-wide ones.
const SHARED_WORDS = {
  global: {
    retry: 'settings:common.retry',
    add: 'settings:common.add',
    loading: 'settings:common.loading',
  },
  workspace: {
    retry: 'common:actions.retry',
    add: 'common:actions.add',
    loading: 'workspaceConfig:skills.catalog.previewLoading',
  },
} as const

/** The i18n key for a short shared word on the given screen. */
export function skillsWord<W extends keyof (typeof SHARED_WORDS)['global']>(
  screen: SkillsScreen,
  word: W,
): (typeof SHARED_WORDS)[SkillsScreen][W] {
  return SHARED_WORDS[screen][word]
}
