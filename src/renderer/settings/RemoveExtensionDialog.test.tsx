// The Remove… confirmation (Extensions REQ-048.4, Build Spec C-17).
// Test Plan: extensions §4.8.1
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionView } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { RemoveExtensionDialog } from './RemoveExtensionDialog'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function extension(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 4, state: 'ready', origin: 'agent', removed: false, whenToUse: '', howTo: null,
    serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: '' },
    itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: ['new'], single: false, records: ['note'] }],
    recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }], ...overrides }
}

let host: HTMLDivElement
let root: Root
const onCancel = vi.fn()
const onRemove = vi.fn()
const dialog = () => document.querySelector('[data-confirm-dialog]')!
const paragraphs = () => [...dialog().querySelectorAll('p')].map(p => p.textContent)
const button = (label: string) => [...dialog().querySelectorAll('button')].find(candidate => candidate.textContent === label)!
const show = (view: ExtensionView) => act(() => root.render(<RemoveExtensionDialog extension={view} onCancel={onCancel} onRemove={onRemove} />))

beforeEach(() => {
  onCancel.mockClear()
  onRemove.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the Remove dialog (REQ-048.4)', () => {
  it('T-U-123 says what stops and what stays, in the extension\'s declared plural names', () => {
    show(extension())
    expect(dialog().querySelector('h3')?.textContent).toBe('Remove Sticky Board?')
    expect(paragraphs()).toStrictEqual([
      'Its panels stop working in every workspace. The boards and notes you saved stay where they are, as files, and are still found by search.',
      'If the agent builds Sticky Board again, it picks them back up.',
    ])
    expect(paragraphs()[0]).toBe(t('settings:extensions.removeDialog.body', { items: 'boards', records: 'notes' }))
    expect([...dialog().querySelectorAll('button')].map(candidate => candidate.textContent)).toStrictEqual([t('common:actions.cancel'), t('settings:extensions.removeDialog.confirm')])
    expect(button('Remove').className).toContain('text-status-failed')
  })

  it('T-U-123 several kinds are joined with "and"', () => {
    show(extension({
      itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: [], single: false, records: [] }, { kind: 'list', label: 'list', plural: 'lists', actions: [], single: false, records: [] }],
      recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }, { kind: 'group', label: 'group', plural: 'groups' }, { kind: 'tag', label: 'tag', plural: 'tags' }],
    }))
    expect(paragraphs()[0]).toBe('Its panels stop working in every workspace. The boards and lists and notes, groups and tags you saved stay where they are, as files, and are still found by search.')
  })

  it('T-U-123 an extension with no declared kinds is told only that its panels stop: nothing about saved things or picking them back up', () => {
    show(extension({ name: 'Whiteboard', origin: 'legacy', itemKinds: [], recordKinds: [] }))
    expect(dialog().querySelector('h3')?.textContent).toBe('Remove Whiteboard?')
    expect(paragraphs()).toStrictEqual(['Its panels stop working in every workspace.'])
    expect(dialog().textContent).not.toMatch(/saved|picks them back up|\{\{/)
    expect([...dialog().querySelectorAll('button')].map(candidate => candidate.textContent)).toStrictEqual([t('common:actions.cancel'), t('settings:extensions.removeDialog.confirm')])
  })

  it('T-U-123 an extension with item kinds but no record kinds gets the full wording, naming only what it saves', () => {
    show(extension({ name: 'Pinboard', itemKinds: [{ kind: 'dashboard', label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true, records: [] }], recordKinds: [] }))
    expect(paragraphs()).toStrictEqual([
      'Its panels stop working in every workspace. The dashboards you saved stay where they are, as files, and are still found by search.',
      'If the agent builds Pinboard again, it picks them back up.',
    ])
    expect(dialog().textContent).not.toMatch(/ and {2}|The {2}you|\{\{/)
    // Several item kinds, still no record kinds.
    show(extension({ name: 'Pinboard', itemKinds: [
      { kind: 'dashboard', label: 'dashboard', plural: 'dashboards', actions: ['open'], single: true, records: [] },
      { kind: 'report', label: 'report', plural: 'reports', actions: ['new'], single: false, records: [] },
      { kind: 'chart', label: 'chart', plural: 'charts', actions: ['new'], single: false, records: [] },
    ], recordKinds: [] }))
    expect(paragraphs()[0]).toBe('Its panels stop working in every workspace. The dashboards, reports and charts you saved stay where they are, as files, and are still found by search.')
    expect(paragraphs()).toHaveLength(2)
  })

  it('T-U-123 record kinds with no item kinds are named the same way; only "declares no kinds at all" gets the one sentence', () => {
    show(extension({ itemKinds: [], recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }] }))
    expect(paragraphs()).toStrictEqual([
      'Its panels stop working in every workspace. The notes you saved stay where they are, as files, and are still found by search.',
      'If the agent builds Sticky Board again, it picks them back up.',
    ])
  })

  it('T-U-123 Cancel and Escape cancel; Remove confirms; nothing is removed by opening it', () => {
    show(extension())
    expect(onRemove).not.toHaveBeenCalled()
    act(() => button(t('common:actions.cancel')).click())
    expect(onCancel).toHaveBeenCalledTimes(1)
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(onRemove).not.toHaveBeenCalled()
    act(() => button('Remove').click())
    expect(onRemove).toHaveBeenCalledTimes(1)
  })
})
