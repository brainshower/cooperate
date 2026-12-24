// Test Plan: voice-interface §4.3.10
import { BRAND } from '../../../shared/brand'
import { expect, test } from 'vitest'
import type { AgentStatus } from '../../../shared/agentOverview'
import { voiceStatus, voiceStatusColor } from './voiceStatus'

test('T-U-087 idle and closed-with-success show Finished; every other status is unchanged', () => {
  expect(voiceStatus('idle')).toStrictEqual({ display: 'finished', label: 'Finished' })
  expect(voiceStatus('closed', { outcome: 'done' })).toStrictEqual({ display: 'finished', label: 'Finished' })
  const unchanged: [AgentStatus, string][] = [['working', 'Working'], ['waiting-on-sub-agents', 'Waiting on sub-agents'], ['needs-input', 'Needs You'], ['failed', 'Failed']]
  for (const [status, label] of unchanged) expect(voiceStatus(status)).toStrictEqual({ display: status, label })
  // Closed without success is not Finished.
  expect(voiceStatus('closed', { outcome: 'failed' }).display).toBe('failed')
  for (const outcome of ['stopped', 'incomplete', 'escalated', 'handed-off'] as const) expect(voiceStatus('closed', { outcome }).display).toBe('closed')
  expect(voiceStatus('closed').display).toBe('closed')
})

test('T-U-087 any status with voice.interrupted shows Failed — "Cate quit before this finished"', () => {
  const voice = { interrupted: { at: 1, lastUserMessage: 'Add a bugs child' } }
  for (const status of ['idle', 'working', 'waiting-on-sub-agents', 'needs-input', 'failed', 'closed'] as const) {
    expect(voiceStatus(status, { voice })).toStrictEqual({ display: 'failed', label: 'Failed', interrupted: `${BRAND.name} quit before this finished` })
  }
  expect(voiceStatus('idle', { voice: {} }).display).toBe('finished')
})

test('T-U-087 Finished is sky blue; the Phase 9 colours stay with their statuses', () => {
  expect(voiceStatusColor('finished')).toBe('var(--status-finished)')
  expect(voiceStatusColor('working')).toBe('var(--status-working)')
  expect(voiceStatusColor('waiting-on-sub-agents')).toBe('var(--status-waiting)')
  expect(voiceStatusColor('needs-input')).toBe('var(--status-needs-input)')
  expect(voiceStatusColor('failed')).toBe('var(--status-failed)')
})
