// Test Plan: external-tools §4.7.4
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { createSettingsAttention } from './settingsAttention'
import type { SettingsAttentionItem } from '../shared/settingsAttention'

test('T-U-21b.3.02 Got it survives a restart until the cause changes', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'settings-attention-'))
  const key: SettingsAttentionItem = {
    id: 'missing-key', section: 'external-tools', item: 'demo',
    reason: 'needs-key', message: { key: 'externalTools:attention.key', params: { service: 'Demo' } },
  }
  const actions = { ...key, id: 'new-action', reason: 'new-actions' as const }
  const offline = { ...key, id: 'address-unavailable', reason: 'not-working' as const }
  try {
    const attention = createSettingsAttention(dir)
    attention.replace('external-tools', [key, actions])
    expect(attention.list()).toStrictEqual([key, actions])
    attention.dismiss(key.id)
    expect(attention.list()).toStrictEqual([actions])

    const restarted = createSettingsAttention(dir)
    restarted.replace('external-tools', [key, actions])
    expect(restarted.list()).toStrictEqual([actions])
    restarted.replace('external-tools', [offline, actions])
    expect(restarted.list()).toStrictEqual([offline, actions])
    restarted.replace('external-tools', [key, actions])
    expect(restarted.list()).toStrictEqual([key, actions])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
