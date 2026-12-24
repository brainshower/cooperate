// @vitest-environment jsdom
// The shared dialog card carries the theme's text colour. Dialogs portal into
// <body>, which is `text-white`, so a card without its own colour shows white
// text on the light theme's light surface (DGAP-036: the Spawn workers dialog).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, test } from 'vitest'
import { CARD_SURFACE, Modal, ModalCard, PaletteDialogShell } from './Modal'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const classesOf = (element: Element | null | undefined): string[] => (element?.getAttribute('class') ?? '').split(/\s+/)

test('the shared card surface sets the theme text colour, for overlays that use it by hand', () => {
  expect(CARD_SURFACE.split(/\s+/)).toContain('text-primary')
})

test('a portaled Modal\'s card sets the theme text colour on the card its body inherits from', () => {
  act(() => root.render(<Modal title="Spawn workers" onClose={() => {}}><label data-probe>Role</label></Modal>))
  const card = document.querySelector('[role="dialog"]')?.firstElementChild
  expect(classesOf(card)).toContain('text-primary')
  expect(card?.contains(document.querySelector('[data-probe]'))).toBe(true)
})

test('a card given its own surface keeps the theme text colour', () => {
  const surface = 'rounded-xl bg-surface-1 border border-strong'
  act(() => root.render(<Modal onClose={() => {}} surfaceClassName={surface}><p data-probe>Remove it?</p></Modal>))
  const card = document.querySelector('[role="dialog"]')?.firstElementChild
  expect(classesOf(card)).toStrictEqual(expect.arrayContaining(['text-primary', 'bg-surface-1', 'border-strong']))
  act(() => root.render(<ModalCard surfaceClassName="bg-surface-2"><p>Locked</p></ModalCard>))
  expect(classesOf(host.firstElementChild)).toContain('text-primary')
})

test('the palette shell\'s card and aside card set the theme text colour', () => {
  act(() => root.render(<PaletteDialogShell onClose={() => {}} cardClassName="w-[600px]" cardProps={{ 'data-probe': 'card' }} aside={<p>Preview</p>} asideClassName="w-[300px]"><p>Search</p></PaletteDialogShell>))
  expect(classesOf(document.querySelector('[data-probe="card"]'))).toContain('text-primary')
  expect(classesOf(document.querySelector('.w-\\[300px\\]'))).toContain('text-primary')
})

// Not yet on Testing Library (importing it turns its rules on for the older tests here), so the
// dialog's name is read as ARIA defines it: the text of the element `aria-labelledby` names.
const dialogName = (): string | undefined => {
  const id = document.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby')
  return id ? document.getElementById(id)?.textContent ?? undefined : undefined
}

// Requirement (draft): UNIT-015 (decided 2026-12-21): A dialog with a title shall be named by that title, unless its caller names it.
test('a titled Modal is named by its title', () => {
  act(() => root.render(<Modal title="Spawn workers" onClose={() => {}}><p>Body</p></Modal>))
  expect(dialogName()).toBe('Spawn workers')
})

test('a Modal named by its caller keeps that name rather than its title', () => {
  act(() => root.render(<Modal title="Header" ariaLabelledBy="caller-title" onClose={() => {}}><h3 id="caller-title">Rename it</h3></Modal>))
  expect(dialogName()).toBe('Rename it')
})

test('a Modal with no title and no caller name points at no element', () => {
  act(() => root.render(<Modal onClose={() => {}}><p>Body</p></Modal>))
  expect(document.querySelector('[role="dialog"]')).not.toHaveAttribute('aria-labelledby')
})
