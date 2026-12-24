// Test Plan: external-tools §4.7.2
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
import { createInterruptStore } from '../interrupts/interruptStore'
import { askToolQuestion, elicitationFields } from './elicitation'
import { toolQuestionAnswer } from '../../shared/externalTools/questionAnswer'

test('T-U-21b.3.01 maps the supported primitive types and rejects nested or sensitive fields', () => {
  const fields = elicitationFields({ type: 'object', required: ['name', 'number', 'urgent'], properties: {
    name: { type: 'string', title: 'Issue title' },
    number: { type: 'integer', minimum: 1 },
    urgent: { type: 'boolean' },
    project: { type: 'string', oneOf: [{ const: 'docs', title: 'Documentation' }, { const: 'app', title: 'Product' }] },
  } })!
  expect(fields).toMatchObject([
    { key: 'name', kind: 'string', text: 'Issue title', required: true },
    { key: 'number', kind: 'integer', min: 1, required: true },
    { key: 'urgent', kind: 'boolean', choices: ['true', 'false'] },
    { key: 'project', kind: 'choice', choices: ['docs', 'app'], labels: ['Documentation', 'Product'], required: false },
  ])
  expect(toolQuestionAnswer(fields, {
    notes: ['Review keyboard shortcuts', '2', '', ''], choices: [[], [], ['false'], ['docs']],
  })).toStrictEqual({ name: 'Review keyboard shortcuts', number: 2, urgent: false, project: 'docs' })
  expect(toolQuestionAnswer(fields, { notes: ['', 'NaN', '', ''], choices: [[], [], [], []] })).toBeUndefined()
  expect(elicitationFields({ type: 'object', properties: { nested: { type: 'object' } } })).toBeUndefined()
  expect(elicitationFields({ type: 'object', properties: { token: { type: 'string' } } })).toBeUndefined()
})

test('T-U-21b.3.01 refuses unsupported requests without opening a form and cancels an open question on caller abort', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tool-question-'))
  const authority = createInterruptStore({ userData: dir })
  const caller = { actor: { id: 'caller', kind: 'agent', displayName: 'Caller', color: '#999' },
    workspaceId: 'work', panelId: 'panel' } as const
  const tool = { toolId: 'tool', service: 'Tool', callRef: 'call', action: 'do_work' }
  const controller = new AbortController()
  const waiting = vi.fn()
  const ask = (input: Parameters<typeof askToolQuestion>[3], containsCredential = async () => false) =>
    askToolQuestion(authority, caller, tool, input, controller.signal, waiting, containsCredential)
  const form = { message: 'Choose an option.', requestedSchema: { type: 'object' as const, properties: {} } }
  try {
    await expect(ask({ ...form, requestedSchema: { type: 'object', properties: { nested: { type: 'object' } } } } as never))
      .resolves.toStrictEqual({ action: 'decline' })
    await expect(ask({ mode: 'url', message: 'Visit service', url: 'https://example.invalid', elicitationId: 'url' }))
      .resolves.toStrictEqual({ action: 'decline' })
    await expect(ask({ ...form, requestedSchema: { type: 'object', properties: { password: { type: 'string' } } } }))
      .resolves.toStrictEqual({ action: 'decline' })
    await expect(ask(form, async () => true)).resolves.toStrictEqual({ action: 'decline' })
    expect(waiting).not.toHaveBeenCalled()
    expect(authority.listPending()).toStrictEqual([])

    const pending = ask(form)
    await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce())
    controller.abort()
    await expect(pending).resolves.toStrictEqual({ action: 'cancel' })
    expect(authority.listPending()).toStrictEqual([])
  } finally {
    controller.abort()
    authority.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
