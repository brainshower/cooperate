// Test Plan: external-tools §3.1, external-tools §4.1.4
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { expect, test } from 'vitest'
import { toolHealthFix, toolHealthLink, toolStatusLabels } from '../../shared/externalTools/health'
import type { ToolRecord } from '../../shared/externalTools/types'
import { englishText } from '../../shared/i18n'
import { connectionFailure } from './health'

const record = { id: 'sample', name: 'Sample', enabled: true, signIn: 'none', actions: {} } as const
const program: ToolRecord = { ...record, kind: 'program', command: 'npx' }
const web: ToolRecord = { ...record, kind: 'web', url: 'https://example.invalid/mcp' }

test('T-U-21a.1.10 maps health to display labels, fixes, and the reason for failure', () => {
  expect(Object.values(toolStatusLabels).map(key => englishText({ key })))
    .toStrictEqual(['Connected', 'Connecting…', 'Needs sign-in', 'Needs a key', 'Not working', 'Not tried yet', 'Off'])
  expect(toolHealthFix({ status: 'needs-key' })).toBe('externalTools:health.addKey')
  expect(toolHealthFix({ status: 'needs-sign-in' })).toBe('externalTools:health.signIn')
  expect(toolHealthFix({ status: 'not-tried' })).toBe('externalTools:detail.test')
  expect(toolHealthFix({ status: 'off' })).toBeUndefined()
  expect(toolHealthFix({ status: 'not-working' })).toBe('externalTools:health.howToFix')
  expect(connectionFailure(program, { code: 'ENOENT' }, true).reason?.key).toBe('externalTools:health.missingNode')
  expect(connectionFailure({ ...program, command: 'uvx' }, { code: 'ENOENT' }, true).reason)
    .toStrictEqual({ key: 'externalTools:health.missingProgram', params: { command: 'uvx' } })
  expect(connectionFailure(program, undefined, true).reason?.key).toBe('externalTools:health.programExitedAtStart')
  expect(connectionFailure(program, undefined, false).reason?.key).toBe('externalTools:health.programExited')
  expect(connectionFailure(web, undefined, true).reason?.key).toBe('externalTools:health.addressUnavailable')
  expect(connectionFailure(web, { code: 401 }, true).reason?.key).toBe('externalTools:health.signInRefused')
  expect(connectionFailure(web, { code: ErrorCode.RequestTimeout }, true).reason?.key).toBe('externalTools:health.timeout')
  expect(connectionFailure({ ...web, url: 'http://[::1]:3845/mcp' }, undefined, true).reason?.key)
    .toBe('externalTools:health.localAddressUnavailable')
})

test('T-I-21a.1.16 supplies the reason and help link for a missing program', () => {
  const health = connectionFailure(program, { code: 'ENOENT' }, true)
  expect(health.reason && englishText(health.reason)).toBe("Couldn't start: Node isn't installed on this computer.")
  expect(toolHealthLink(health)).toBe('https://nodejs.org/en/download')
  expect(toolHealthLink(connectionFailure(web, undefined, true))).toBeUndefined()
})
