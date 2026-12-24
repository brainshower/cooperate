// Test Plan: external-tools §4.3.4
import { expect, vi, test } from 'vitest'
import type { ActionInfo, ToolRecord } from './types'
import { actionPolicy, defaultActionGroup } from './actionGroups'

const tool: ToolRecord = { id: 'sample', name: 'Sample', kind: 'web', signIn: 'none', actions: {}, enabled: true }
function action(name: string, hints?: ActionInfo['hints']): ActionInfo {
  return { name, hints, inputSchema: { type: 'object' } }
}

test('T-U-21a.3.04 takes read and destructive hints before action names', () => {
  expect(defaultActionGroup(action('delete_readable', { readOnlyHint: true }))).toBe('reads')
  expect(defaultActionGroup(action('get_date', { destructiveHint: true }))).toBe('sends')
  expect(defaultActionGroup(action('send_notice', { readOnlyHint: false }))).toBe('changes')
})

test('T-U-21a.3.05 matches case-insensitive whole words and groups unmarked Gmail sends', () => {
  expect(actionPolicy(tool, action('SEND_email'))).toMatchObject({ group: 'sends', setting: 'ask' })
  expect(defaultActionGroup(action('listing_send'))).toBe('sends')
  expect(defaultActionGroup(action('resend'))).toBe('changes')
  expect(defaultActionGroup(action('list_issues'))).toBe('reads')
})

test('T-U-21a.3.07 catch-all actions ask first unless the user gave them a setting', () => {
  const raw = action('execute_request')
  expect(actionPolicy(tool, raw)).toMatchObject({ catchAll: true, setting: 'ask' })
  expect(actionPolicy({ ...tool, actions: { execute_request: { setting: 'off' } } }, raw).setting).toBe('off')
})

vi.mock('./gallery', async importOriginal => {
  const module = await importOriginal<typeof import('./gallery')>()
  const gallery = [...module.GALLERY, { id: 'fixture', settingOverrides: { read_sample: 'ask' } }]
  return { ...module, GALLERY: gallery }
})

test('T-U-21a.3.06 a shipped override supersedes the group default', () => {
  expect(actionPolicy({ ...tool, galleryId: 'fixture' }, action('read_sample'))).toMatchObject({
    group: 'reads', setting: 'ask',
  })
})
