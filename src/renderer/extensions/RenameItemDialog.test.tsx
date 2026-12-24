// @vitest-environment jsdom
// Extensions REQ-016.1 (Build Spec C-8): the Rename dialog of an item, and the
// rename it sends as the user.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { t } from '../../shared/i18n'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'
import { RenameItemDialog } from './RenameItemDialog'
import { renameItem } from './itemActions'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const onCancel = vi.fn(); const onRename = vi.fn()
async function render(name = 'Vendor renewal') {
  await act(async () => { root.render(<RenameItemDialog name={name} onCancel={onCancel} onRename={onRename} />) })
}
const field = () => document.querySelector<HTMLInputElement>('[data-extension-rename-field]')!
const button = (text: string) => [...document.querySelectorAll('button')].find(item => item.textContent === text)!
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const submit = () => act(async () => { field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })

afterEach(() => { act(() => root.unmount()); root = createRoot(host); onCancel.mockClear(); onRename.mockClear() })

describe('Rename an item', () => {
  it('T-U-048 is titled "Rename" and starts with the name in the field, focused and selected', async () => {
    await render()
    expect(document.querySelector('[data-extension-rename-dialog] h3')!.textContent).toBe(t('extensions:dialogs.rename.title'))
    expect(t('extensions:dialogs.rename.title')).toBe('Rename')
    expect(field().value).toBe('Vendor renewal')
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toStrictEqual([0, 'Vendor renewal'.length])
  })

  it('T-U-048 has Cancel and Rename, and Rename sends the new name, trimmed', async () => {
    await render()
    expect(button(t('common:actions.cancel'))).toBeTruthy()
    expect(button(t('extensions:dialogs.rename.confirm')).textContent).toBe('Rename')
    await type('  Vendor renewal 2027 ')
    await submit()
    expect(onRename).toHaveBeenCalledWith('Vendor renewal 2027')
  })

  it('T-U-048 Rename is disabled while the field is empty or only spaces, and Enter then renames nothing', async () => {
    await render()
    for (const blank of ['', '   ']) {
      await type(blank)
      expect(button(t('extensions:dialogs.rename.confirm')).disabled).toBe(true)
      await submit()
    }
    expect(onRename).not.toHaveBeenCalled()
    await type('Renewals')
    expect(button(t('extensions:dialogs.rename.confirm')).disabled).toBe(false)
  })

  it('T-U-048 Cancel and Escape close it without renaming', async () => {
    await render()
    await act(async () => { button(t('common:actions.cancel')).click() })
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(onRename).not.toHaveBeenCalled()
  })
})

describe('saving the name', () => {
  const extensionItemAction = vi.fn()
  const target = { workspaceId: 'ws', itemId: 'itm_1a2b3c', name: 'Vendor renewal', kindLabel: 'board' }
  beforeEach(() => {
    extensionItemAction.mockReset()
    useTransientNoticeStore.setState({ notice: null })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { extensionItemAction }
  })

  it('T-U-048 goes to the main process as the user’s rename of that item', async () => {
    extensionItemAction.mockResolvedValue({ ok: true })
    await expect(renameItem(target, ' Renewals ')).resolves.toBe(true)
    expect(extensionItemAction).toHaveBeenCalledWith({ action: 'rename', workspaceId: 'ws', itemId: 'itm_1a2b3c', name: 'Renewals' })
    expect(useTransientNoticeStore.getState().notice).toBeNull()
  })

  it('T-U-048 the same name, or a blank one, sends nothing', async () => {
    await expect(renameItem(target, 'Vendor renewal')).resolves.toBe(true)
    await expect(renameItem(target, '   ')).resolves.toBe(false)
    expect(extensionItemAction).not.toHaveBeenCalled()
  })

  it('T-U-048 a refusal, or a call that fails, shows one error notice and reports no rename', async () => {
    extensionItemAction.mockResolvedValue({ ok: false, code: 'read-only', message: 'archived' })
    await expect(renameItem(target, 'Renewals')).resolves.toBe(false)
    expect(useTransientNoticeStore.getState().notice).toMatchObject({ state: 'error', lead: t('extensions:menu.failed.renameLead', { kind: 'board' }), what: t('extensions:menu.failed.nothingChanged') })
    useTransientNoticeStore.setState({ notice: null })
    extensionItemAction.mockRejectedValue(new Error('gone'))
    await expect(renameItem(target, 'Renewals')).resolves.toBe(false)
    expect(useTransientNoticeStore.getState().notice?.state).toBe('error')
  })
})
