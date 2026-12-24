// Test Plan: external-tools §4.4.7
import { expect, test } from 'vitest'
import type { ToolApproval } from '../../shared/externalTools/types'
import { reviewSchema } from './reviewSchema'

const args = { to: 'f@example.invalid', body: 'Hi', file: 'content', options: { limit: 5 }, owner_id: 'abc' }
const approval: ToolApproval = { toolId: 'gmail', service: 'Gmail', action: 'send_email', group: 'sends', catchAll: false, callerKind: 'agent',
  items: [{ id: 'one', args, summary: '', schemaRef: { type: 'object', properties: {
    to: { type: 'string', format: 'email' }, file: { type: 'string', contentEncoding: 'base64' }, options: { type: 'object' },
  } } }] }

test('T-U-21a.4.04 groups and types fields from the exact call and schema', () => {
  const result = reviewSchema(approval, args)
  expect(result.gmail).toBe(true)
  expect(result.groups.goesTo).toStrictEqual([expect.objectContaining({ key: 'to', type: 'email' })])
  expect(result.groups.content).toStrictEqual([expect.objectContaining({ key: 'body', type: 'string' })])
  expect(result.groups.details).toStrictEqual([expect.objectContaining({ key: 'options', type: 'json' }), expect.objectContaining({ key: 'owner_id' })])
})

test('T-U-21a.4.05 marks unnamed IDs and binary attachments, and a catch-all exposes only JSON', () => {
  const result = reviewSchema(approval, args)
  expect(result.unnamed).toStrictEqual(['owner_id'])
  expect(result.groups.attachments[0]).toMatchObject({ key: 'file', type: 'file' })
  expect(Object.values(reviewSchema({ ...approval, catchAll: true }, args).groups).flat()).toStrictEqual([])
})
