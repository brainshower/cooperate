// Test Plan: phase-5-multi-agent-research §4.2
import { expect, test } from 'vitest'
import { t } from '../../shared/i18n'
import { pauseState } from './TeamPauseControl'
test('T-U-5.2.19 derives pausing versus paused from pause state', () => {
  const state = { actors: [], workspace: true, teams: ['lead'], workingActorIds: ['worker'] }
  expect(pauseState(state, ['lead', 'worker'])).toBe('pausing')
  expect(pauseState({ ...state, workingActorIds: [] }, ['lead', 'worker'])).toBe('paused')
  expect(pauseState({ ...state, workspace: false }, ['lead', 'worker'])).toBe('pausing')
  expect(pauseState({ ...state, workspace: false, teams: [], actors: [] }, ['lead', 'worker'])).toBeUndefined()
  // The states read as before.
  expect(t('workspace:team.pause.pausing')).toBe('pausing…')
  expect(t('workspace:team.pause.paused')).toBe('paused')
  expect(t('workspace:team.pause.resumePausing')).toBe('Resume · pausing…')
  expect(t('workspace:team.pause.resumePaused')).toBe('Resume · paused')
})
