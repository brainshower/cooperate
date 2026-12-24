// @vitest-environment jsdom
// The name → icon lookup behind extension icons and icon choices (Extensions REQ-001.4, Build Spec C-28).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { NotePencil, PuzzlePiece, PushPin } from '@phosphor-icons/react'
import { ExtensionIcon, phosphorIconByName } from './extensionIcon'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | undefined; let root: ReturnType<typeof createRoot> | undefined
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = undefined; root = undefined })
function draw(element: React.ReactElement): SVGElement {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root!.render(element))
  return host.querySelector('svg')!
}

describe(phosphorIconByName, () => {
  it('T-U-143 finds an icon by its kebab-case name, and by the PascalCase name', () => {
    expect(phosphorIconByName('note-pencil')).toBe(NotePencil)
    expect(phosphorIconByName('push-pin')).toBe(PushPin)
    expect(phosphorIconByName('puzzle-piece')).toBe(PuzzlePiece)
    expect(phosphorIconByName('NotePencil')).toBe(NotePencil)
    expect(phosphorIconByName(' note-pencil ')).toBe(NotePencil)
  })

  it('T-U-144 returns null for a missing, empty or unknown name, and for exports that are not glyphs', () => {
    for (const name of [undefined, null, '', '  ', 'no-such-icon', 'icon-context', 'icon-base', 'IconContext', 'SSR', 'constructor', '__proto__', 'to-string', '../x', 42 as unknown as string])
      expect(phosphorIconByName(name), String(name)).toBeNull()
  })
})

describe(ExtensionIcon, () => {
  it('T-U-143 draws the named icon in the extension colour at the asked size', () => {
    const named = draw(<ExtensionIcon name="note-pencil" size={20} className="shrink-0" />)
    const reference = draw(<NotePencil size={20} />)
    expect(named.innerHTML).toBe(reference.innerHTML)
    expect(named.style.color).toBe('var(--panel-extension)')
    expect(named.getAttribute('width')).toBe('20')
    expect(named.getAttribute('class')).toContain('shrink-0')
    expect(named.getAttribute('aria-hidden')).toBe('true')
  })

  it('T-U-144 draws the puzzle piece for a missing or unknown name, muted when asked', () => {
    const puzzle = draw(<PuzzlePiece size={16} />).innerHTML
    const unknown = draw(<ExtensionIcon name="no-such-icon" />)
    expect(unknown.innerHTML).toBe(puzzle)
    expect(unknown.style.color).toBe('var(--panel-extension)')
    const missing = draw(<ExtensionIcon muted />)
    expect(missing.innerHTML).toBe(puzzle)
    expect(missing.style.color).toBe('var(--text-muted)')
  })
})
