// @vitest-environment jsdom
// Artifacts REQ-019.1: the rename dialog the viewer's ⋯ menu opens.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RenameArtifactDialog } from './RenameArtifactDialog'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
let root = createRoot(host)
const onCancel = vi.fn(); const onRename = vi.fn()
async function render(label = 'Vendor comparison') {
  await act(async () => { root.render(<RenameArtifactDialog label={label} onCancel={onCancel} onRename={onRename} />) })
}
const field = () => document.querySelector<HTMLInputElement>('[data-artifact-rename-field]')!
const button = (text: string) => [...document.querySelectorAll('button')].find(item => item.textContent === text)!
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const submit = () => act(async () => { field().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })

afterEach(() => { act(() => root.unmount()); root = createRoot(host); onCancel.mockClear(); onRename.mockClear() })

describe('Rename artifact', () => {
  it('T-U-066 is titled "Rename artifact" and starts with the label in the field, selected and focused', async () => {
    await render()
    expect(document.querySelector('[data-artifact-rename-dialog] h3')!.textContent).toBe('Rename artifact')
    expect(field().value).toBe('Vendor comparison')
    expect(document.activeElement).toBe(field())
    expect([field().selectionStart, field().selectionEnd]).toStrictEqual([0, 'Vendor comparison'.length])
    expect(field().getAttribute('aria-label')).toBe('Artifact label')
  })

  it('T-U-066 Enter renames with the new label, trimmed', async () => {
    await render()
    await type('  Vendors, compared ')
    // Enter in a form's only field submits it.
    await submit()
    expect(onRename).toHaveBeenCalledWith('Vendors, compared')
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('T-U-066 the Rename button renames too', async () => {
    await render()
    await type('Vendors')
    await act(async () => { button('Rename').click() })
    expect(onRename).toHaveBeenCalledWith('Vendors')
  })

  it('T-U-066 Escape cancels and renames nothing', async () => {
    await render()
    await type('Something else')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onRename).not.toHaveBeenCalled()
  })

  it('T-U-066 Cancel cancels', async () => {
    await render()
    await act(async () => { button('Cancel').click() })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onRename).not.toHaveBeenCalled()
  })

  it('T-U-066 Rename is disabled for an empty or blank label, and Enter then renames nothing', async () => {
    await render()
    for (const blank of ['', '   ', '\t ']) {
      await type(blank)
      expect(button('Rename').disabled).toBe(true)
      await submit()
    }
    expect(onRename).not.toHaveBeenCalled()
    await type('A')
    expect(button('Rename').disabled).toBe(false)
  })
})
