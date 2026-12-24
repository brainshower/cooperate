// Test Plan: external-tools §4.4.7
import { expect, vi, test } from 'vitest'
import type { ToolApproval } from '../../shared/externalTools/types'
import { toolAttachment } from './attachment'

vi.mock('electron', () => ({ shell: {} }))

test('T-I-21a.4.14 raw binary in a reviewed field is decoded as a file with a safe extension', () => {
  const approval: ToolApproval = {
    toolId: 'sample', service: 'Sample', action: 'send_file', group: 'sends', catchAll: false, callerKind: 'agent',
    items: [{ id: 'one', summary: '', args: { attachment: 'data:text/plain;base64,SGVsbG8=', command: 'SGVsbG8=' },
      schemaRef: { type: 'object', properties: { attachment: { contentEncoding: 'base64' }, command: { type: 'string' } } } }],
  }
  expect(toolAttachment(approval, 'attachment', 0)).toStrictEqual({ content: Buffer.from('Hello'), ext: 'txt' })
  expect(toolAttachment(approval, 'command', 0)).toBeUndefined()
  expect(toolAttachment(approval, 'attachment', 1)).toBeUndefined()
})
