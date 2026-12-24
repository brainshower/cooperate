// @vitest-environment jsdom
// Settings → Extensions → Edit (Extensions REQ-050, Build Spec C-19): the entry
// turns into a form; nothing is saved until Save, and Cancel discards.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExtensionEdit, ExtensionEditResult, ExtensionView } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { useExtensionsStore } from '../stores/extensionsStore'
import { ExtensionEntry } from './ExtensionEntry'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const OWN = 'Loose notes that belong together but aren\'t tasks yet.'
function extension(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 4, state: 'ready', origin: 'agent', removed: false,
    whenToUse: OWN, howTo: null, serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: OWN },
    itemKinds: [{ kind: 'board', label: 'board', plural: 'boards', actions: ['new', 'open'], single: false, records: ['note'] }],
    recordKinds: [{ kind: 'note', label: 'note', plural: 'notes' }], ...overrides }
}

let host: HTMLDivElement
let root: Root
let extensionEdit: ReturnType<typeof vi.fn<(id: string, edit: ExtensionEdit) => Promise<ExtensionEditResult>>>

/** Draws the entry the way the list does: from the store, so a save or a replace reaches it. */
function Listed() {
  const view = useExtensionsStore(state => state.installed[0])
  return view ? <ExtensionEntry extension={view} onRemove={() => {}} /> : null
}
function mount(view = extension()) {
  useExtensionsStore.setState({ installed: [view] })
  act(() => root.render(<Listed />))
}
const q = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)
const form = () => q<HTMLFormElement>('[data-extension-edit-form]')
const nameField = () => q<HTMLInputElement>('[data-extension-edit-name]')!
const whenField = () => q<HTMLTextAreaElement>('[data-extension-edit-when]')!
const saveButton = () => q<HTMLButtonElement>('[data-extension-edit-save]')!
const click = (selector: string) => act(() => { q(selector)!.click() })
function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const save = async () => { await act(async () => { saveButton().click() }) }

beforeEach(() => {
  extensionEdit = vi.fn(async (_id, edit) => {
    const now = useExtensionsStore.getState().installed[0]
    return { ok: true as const, extension: { ...now, ...(edit.name !== undefined ? { name: edit.name } : {}), ...(edit.icon !== undefined ? { icon: edit.icon } : {}), ...(edit.whenToUse !== undefined ? { whenToUse: edit.whenToUse } : {}) } }
  })
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: { extensionEdit } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.querySelectorAll('[data-icon-picker]').forEach(node => node.remove())
})

describe('Settings → Extensions → Edit: the form (REQ-050.1 – .4, .7)', () => {
  it('T-U-125 at rest the entry has Edit and Remove… and no help line; Edit turns it into the form in place', () => {
    mount()
    expect([...host.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Edit', 'Remove…'])
    expect(form()).toBeNull()
    expect(host.querySelector('[data-extension-edit-help]')).toBeNull()
    expect(host.textContent).not.toContain('Agents read this')
    expect(host.textContent).not.toContain('Click the icon')

    click('[data-extension-entry-edit]')
    // The same entry, now a form: the at-rest name, version, access and buttons are gone.
    expect(form()!.dataset.extensionEntry).toBe('sticky-board')
    expect(form()!.id).toBe('extension-entry-sticky-board')
    expect(host.querySelectorAll('[data-extension-entry]')).toHaveLength(1)
    expect(host.querySelector('[data-extension-entry-edit]')).toBeNull()
    expect(host.querySelector('[data-extension-entry-remove]')).toBeNull()
    // The icon (a button that opens the picker), Name, When to use it, and the two help lines.
    expect(q('[data-icon-picker-button]')!.getAttribute('aria-label')).toBe('Change icon')
    expect(nameField().value).toBe('Sticky Board')
    expect(nameField().labels![0].textContent).toBe('Name')
    expect(document.activeElement).toBe(nameField())
    expect(q('[data-extension-edit-help="name"]')!.textContent).toBe('Click the icon to choose another. The name is what you see in menus, on tabs and here.')
    expect(whenField().value).toBe(OWN)
    expect(whenField().labels![0].textContent).toBe('When to use it')
    expect(q('[data-extension-edit-own-wording]')!.textContent).toBe('Use the extension\'s own wording')
    expect(q('[data-extension-edit-help="whenToUse"]')!.textContent).toBe('Agents read this to decide whether Sticky Board fits what they\'re doing. Say what it\'s for and what it isn\'t for. Your wording is kept when the extension is replaced.')
    expect([...form()!.querySelectorAll('button')].slice(-2).map(button => button.textContent)).toStrictEqual([t('common:actions.cancel'), 'Save'])
    expect(saveButton().disabled).toBe(false)
  })

  it('T-U-125 Save sends only what was changed, and the entry shows the saved values at rest', async () => {
    mount()
    click('[data-extension-entry-edit]')
    type(nameField(), '  Loose notes ')
    type(whenField(), 'Ideas only. Not for tasks.')
    // Nothing is saved while typing.
    expect(extensionEdit).not.toHaveBeenCalled()
    expect(useExtensionsStore.getState().installed[0].name).toBe('Sticky Board')
    await save()
    expect(extensionEdit).toHaveBeenCalledTimes(1)
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { name: 'Loose notes', whenToUse: 'Ideas only. Not for tasks.' })
    expect(form()).toBeNull()
    expect(q('[data-extension-entry-name]')!.textContent).toBe('Loose notes')
    expect(q('[data-extension-entry-when]')!.textContent).toContain('Ideas only. Not for tasks.')
    expect(host.querySelector('[data-extension-edit-help]')).toBeNull()
    expect(document.activeElement).toBe(q('[data-extension-entry-edit]'))
  })

  it('T-U-125 Enter in the Name field saves; Save with nothing changed closes the form and sends nothing', async () => {
    mount()
    click('[data-extension-entry-edit]')
    await save()
    expect(extensionEdit).not.toHaveBeenCalled()
    expect(form()).toBeNull()

    click('[data-extension-entry-edit]')
    type(nameField(), 'Notes wall')
    await act(async () => { form()!.requestSubmit() })
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { name: 'Notes wall' })
    expect(q('[data-extension-entry-name]')!.textContent).toBe('Notes wall')
  })

  it('T-U-125 a blank name disables Save, and nothing is sent', async () => {
    mount()
    click('[data-extension-entry-edit]')
    for (const blank of ['', '   ']) {
      type(nameField(), blank)
      expect(saveButton().disabled).toBe(true)
      await act(async () => { form()!.requestSubmit() })
      expect(extensionEdit).not.toHaveBeenCalled()
      expect(form()).not.toBeNull()
      // The help still names the extension.
      expect(q('[data-extension-edit-help="whenToUse"]')!.textContent).toContain('whether Sticky Board fits')
    }
    type(nameField(), 'Wall')
    expect(saveButton().disabled).toBe(false)
  })

  it('T-U-125 Cancel discards what was typed: nothing is sent, the entry is as it was, and Edit opens with the saved values', () => {
    mount()
    click('[data-extension-entry-edit]')
    type(nameField(), 'Something else')
    type(whenField(), 'Other wording')
    click('[data-extension-edit-cancel]')
    expect(extensionEdit).not.toHaveBeenCalled()
    expect(form()).toBeNull()
    expect(q('[data-extension-entry-name]')!.textContent).toBe('Sticky Board')
    expect(q('[data-extension-entry-when]')!.textContent).toContain(OWN)
    expect(document.activeElement).toBe(q('[data-extension-entry-edit]'))
    click('[data-extension-entry-edit]')
    expect(nameField().value).toBe('Sticky Board')
    expect(whenField().value).toBe(OWN)
  })

  it('T-U-125 Use the extension\'s own wording fills the field with what the installed version declares, unsaved until Save', async () => {
    mount(extension({ whenToUse: 'My wording.' }))
    click('[data-extension-entry-edit]')
    expect(whenField().value).toBe('My wording.')
    click('[data-extension-edit-own-wording]')
    expect(whenField().value).toBe(OWN)
    expect(extensionEdit).not.toHaveBeenCalled()
    expect(useExtensionsStore.getState().installed[0].whenToUse).toBe('My wording.')
    await save()
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { whenToUse: OWN })
  })

  it('T-U-125 an emptied When to use it shows the extension\'s own wording in its place, and saving it blank sends the blank', async () => {
    mount(extension({ whenToUse: 'My wording.' }))
    click('[data-extension-entry-edit]')
    expect(whenField().placeholder).toBe(OWN)
    type(whenField(), '')
    expect(whenField().value).toBe('')
    expect(whenField().placeholder).toBe(OWN)
    expect(saveButton().disabled).toBe(false)
    await save()
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { whenToUse: '' })
  })

  it('T-U-125 an extension replaced while editing keeps what the user typed, and its own wording is the new version\'s', async () => {
    mount()
    click('[data-extension-entry-edit]')
    type(nameField(), 'My board')
    type(whenField(), 'Typed before the replace.')
    const replaced = extension({ version: 5, name: 'Sticky Board 2', whenToUse: 'New wording.', declared: { name: 'Sticky Board 2', icon: 'notepad', whenToUse: 'New wording.' }, icon: 'notepad' })
    act(() => useExtensionsStore.setState({ installed: [replaced] }))
    expect(nameField().value).toBe('My board')
    expect(whenField().value).toBe('Typed before the replace.')
    click('[data-extension-edit-own-wording]')
    expect(whenField().value).toBe('New wording.')
    await save()
    // The icon was never touched, so it is left to follow the new version.
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { name: 'My board', whenToUse: 'New wording.' })
  })

  it('T-U-125 a save that is refused, or that fails, keeps the form with what was typed and says so', async () => {
    mount()
    click('[data-extension-entry-edit]')
    type(nameField(), 'Loose notes')
    extensionEdit.mockResolvedValueOnce({ ok: false, code: 'no-such-extension', message: 'There is no installed extension "sticky-board"' })
    await save()
    expect(form()).not.toBeNull()
    expect(nameField().value).toBe('Loose notes')
    expect(q('[data-extension-edit-failed]')!.textContent).toBe("Couldn't save this change. Try again.")
    expect(q('[data-extension-edit-failed]')!.getAttribute('role')).toBe('alert')
    expect(saveButton().disabled).toBe(false)
    expect(useExtensionsStore.getState().installed[0].name).toBe('Sticky Board')

    extensionEdit.mockRejectedValueOnce(new Error('ipc closed'))
    await save()
    expect(form()).not.toBeNull()
    expect(q('[data-extension-edit-failed]')).not.toBeNull()

    // The next try goes through.
    await save()
    expect(form()).toBeNull()
    expect(q('[data-extension-entry-name]')!.textContent).toBe('Loose notes')
  })

  it('T-U-125 Save is sent once while it is on its way', async () => {
    mount()
    click('[data-extension-entry-edit]')
    type(nameField(), 'Loose notes')
    let finish!: (result: ExtensionEditResult) => void
    extensionEdit.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await save()
    expect(saveButton().disabled).toBe(true)
    await act(async () => { form()!.requestSubmit() })
    expect(extensionEdit).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ ok: true, extension: extension({ name: 'Loose notes' }) }) })
    expect(form()).toBeNull()
  })
})
