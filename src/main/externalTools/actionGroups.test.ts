// Test Plan: external-tools §4.2.4
import { expect, test } from 'vitest'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import type { ActionInfo, ToolRecord } from '../../shared/externalTools/types'

test('T-U-21a.2.03 enforces Off for Figma writes even if enabled in the stored settings', () => {
  const tool: ToolRecord = {
    id: 'figma', name: 'Figma', kind: 'web', enabled: true, signIn: 'none', galleryId: 'figma',
    url: 'http://127.0.0.1:3845/mcp', actions: { use_figma: { setting: 'on' } },
  }
  const write: ActionInfo = { name: 'use_figma', inputSchema: { type: 'object' } }
  const read: ActionInfo = { name: 'get_design_context', inputSchema: { type: 'object' } }
  expect(actionPolicy(tool, write)).toMatchObject({ forcedOff: true, setting: 'off' })
  expect(actionPolicy(tool, read)).toMatchObject({ forcedOff: false, setting: 'on' })
})
