// @vitest-environment jsdom
// Extensions REQ-017.1 – .4 (Build Spec C-9): what the Delete… dialog says.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ItemDeleteInfo } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { DeleteItemDialog } from './DeleteItemDialog'
import { deleteItemText } from './deleteItemText'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const onCancel = vi.fn(); const onConfirm = vi.fn()
const info = (overrides: Partial<ItemDeleteInfo> = {}): ItemDeleteInfo => ({
  name: 'Vendor renewal', kindLabel: 'board', savedIn: 'workspace', gitFolder: null, pointing: [],
  counts: [{ count: 14, label: 'note', plural: 'notes' }, { count: 3, label: 'group', plural: 'groups' }], ...overrides,
})
async function render(value: ItemDeleteInfo) {
  await act(async () => { root.render(<DeleteItemDialog info={value} onCancel={onCancel} onConfirm={onConfirm} />) })
}
const paragraphs = () => [...document.querySelectorAll('[data-extension-delete-text] > p')].map(p => p.textContent)
const button = (text: string) => [...document.querySelectorAll('button')].find(item => item.textContent === text)!
const pointer = (count: number, itemName: string) => ({ count, recordLabel: 'deal', recordPlural: 'deals', itemName })

afterEach(() => { act(() => root.unmount()); root = createRoot(host); onCancel.mockClear(); onConfirm.mockClear() })

describe('Delete an item', () => {
  it('T-U-051 the title names the item, and the body counts each kind of record in the extension’s words', async () => {
    await render(info())
    expect(document.querySelector('[data-confirm-dialog] h3')!.textContent).toBe('Delete “Vendor renewal”?')
    expect(paragraphs()).toStrictEqual([
      'This deletes the board, its 14 notes and 3 groups.',
      "It's in this workspace's own storage, so it can't be brought back.",
      'To put it away without deleting it, use Archive.',
    ])
  })

  it('T-U-051 a kind with no records is left out; one record reads in the singular; none at all names only the item', () => {
    expect(deleteItemText(info({ counts: [{ count: 1, label: 'note', plural: 'notes' }, { count: 0, label: 'group', plural: 'groups' }] })).counts).toBe('This deletes the board and its 1 note.')
    expect(deleteItemText(info({ counts: [] })).counts).toBe('This deletes the board.')
    expect(deleteItemText(info({ counts: [{ count: 0, label: 'note', plural: 'notes' }] })).counts).toBe(t('extensions:dialogs.delete.only', { kind: 'board' }))
    expect(deleteItemText(info({ counts: [{ count: 2, label: 'note', plural: 'notes' }, { count: 3, label: 'group', plural: 'groups' }, { count: 5, label: 'tag', plural: 'tags' }] })).counts)
      .toBe('This deletes the board, its 2 notes, 3 groups and 5 tags.')
  })

  it('T-U-051 an item kept in a folder under git says git can bring its files back', async () => {
    await render(info({ savedIn: 'folder', gitFolder: 'boards/vendor-renewal' }))
    expect(paragraphs()[1]).toBe('Its files are in boards/vendor-renewal; git can bring them back if they were committed.')
  })

  it('T-U-051 a kept folder that is not under git says where the files are and that they can\'t be brought back', () => {
    const text = deleteItemText(info({ savedIn: 'folder', gitFolder: null, folder: 'boards/vendor-renewal' }))
    expect(text.recovery).toBe('Its files are in boards/vendor-renewal, and can\'t be brought back.')
    // In a git repository the git line still wins.
    expect(deleteItemText(info({ savedIn: 'folder', gitFolder: 'boards/vendor-renewal', folder: 'boards/vendor-renewal' })).recovery).toBe('Its files are in boards/vendor-renewal; git can bring them back if they were committed.')
  })

  it('T-U-051 each item pointing at it gets a line, singular and plural, between the storage line and the Archive hint', async () => {
    await render(info({ kindLabel: 'contact list', counts: [{ count: 9, label: 'contact', plural: 'contacts' }], pointing: [pointer(1, 'Enterprise renewals'), pointer(2, 'Pipeline 2027')] }))
    expect(paragraphs()).toStrictEqual([
      'This deletes the contact list and its 9 contacts.',
      "It's in this workspace's own storage, so it can't be brought back.",
      '1 deal in Enterprise renewals points at this contact list. It will show the contact list as missing.2 deals in Pipeline 2027 point at this contact list. It will show the contact list as missing.',
      'To put it away without deleting it, use Archive.',
    ])
    expect([...document.querySelectorAll('[data-extension-delete-pointing] > span')]).toHaveLength(2)
  })

  it('T-U-051 at most three pointing items are named, then "and <k> more"', () => {
    const text = deleteItemText(info({ pointing: [pointer(1, 'A'), pointer(2, 'B'), pointer(3, 'C'), pointer(4, 'D'), pointer(5, 'E')] }))
    expect(text.pointing).toHaveLength(4)
    expect(text.pointing[2]).toBe('3 deals in C point at this board. It will show the board as missing.')
    expect(text.pointing[3]).toBe('and 2 more')
    expect(deleteItemText(info({ pointing: [pointer(1, 'A'), pointer(2, 'B'), pointer(3, 'C')] })).pointing).toHaveLength(3)
  })

  it('T-U-051 Cancel and Delete are the buttons; Delete is the destructive one, and Cancel has the focus', async () => {
    await render(info())
    expect(button(t('extensions:dialogs.delete.confirm')).textContent).toBe('Delete')
    expect(button('Delete').className).toContain('text-status-failed')
    expect(document.activeElement).toBe(button(t('common:actions.cancel')))
    await act(async () => { button('Delete').click() })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await act(async () => { button(t('common:actions.cancel')).click() })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
