// @vitest-environment jsdom
import type { ComponentType, ReactElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  BookOpen,
  FileCsv,
  FileDoc,
  FilePdf,
  FilePpt,
  FileText,
  FileXls,
} from '@phosphor-icons/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileTreeNode, getFileIcon } from './FileTreeNode'

describe(getFileIcon, () => {
  it.each([
    ['pdf', FilePdf, '#e5484d'],
    ['docx', FileDoc, '#4c7ef3'],
    ['odt', FileDoc, '#4c7ef3'],
    ['xlsx', FileXls, '#30a46c'],
    ['ods', FileXls, '#30a46c'],
    ['pptx', FilePpt, '#e5811e'],
    ['odp', FilePpt, '#e5811e'],
    ['csv', FileCsv, '#30a46c'],
    ['epub', BookOpen, '#bf5af2'],
    ['rtf', FileText, '#9ca3af'],
  ] as const)(
    'T-U-041 maps .%s to the specified Phosphor family and document color',
    (extension, expectedIcon, expectedColor) => {
      const result = getFileIcon(extension, false, false)
      const icon = result.icon as ReactElement

      expect(icon.type).toBe(expectedIcon as ComponentType)
      expect(icon.props).toMatchObject({ size: 14 })
      expect(result.color).toBe(expectedColor)
    },
  )
})

describe('Explorer file actions', () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  let root: Root | undefined
  let container: HTMLDivElement | undefined
  afterEach(() => {
    if (root) act(() => root!.unmount())
    container?.remove()
    root = undefined
    container = undefined
    delete (window as any).electronAPI
  })

  function renderFile(onFileOpen = vi.fn(), onSelect = vi.fn(), isDirectory = false, onToggleExpand = vi.fn()) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    const node = { name: isDirectory ? 'src' : 'a.ts', path: isDirectory ? '/repo/src' : '/repo/a.ts', isDirectory, isExpanded: false, children: [], fileExtension: 'ts' }
    act(() => root!.render(<FileTreeNode
      node={node} depth={0} selectedPaths={new Set()} expandedPaths={new Set()}
      childrenCache={new Map()} loadingPaths={new Set()} rootPath="/repo" workspaceId="ws"
      onSelect={onSelect} onFileOpen={onFileOpen} onToggleExpand={onToggleExpand} onExpand={vi.fn()}
    />))
    return container.querySelector('[data-filepath]')!
  }

  it('a single click opens a file; ⌥-click opens it as a tab; the second click of a double-click does nothing more', () => {
    const onFileOpen = vi.fn()
    const row = renderFile(onFileOpen)
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(onFileOpen).toHaveBeenLastCalledWith(['/repo/a.ts'], 'auto')
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, altKey: true })))
    expect(onFileOpen).toHaveBeenLastCalledWith(['/repo/a.ts'], 'tab')
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })))
    act(() => row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(onFileOpen).toHaveBeenCalledTimes(2)
  })

  it('⌘-click and ⇧-click only change the selection; a folder click expands it', () => {
    const onFileOpen = vi.fn(), onSelect = vi.fn()
    const row = renderFile(onFileOpen, onSelect)
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, metaKey: true })))
    act(() => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, shiftKey: true })))
    expect(onFileOpen).not.toHaveBeenCalled()
    expect(onSelect).toHaveBeenCalledTimes(2)
    act(() => root!.unmount()); container!.remove()
    const toggle = vi.fn(), open2 = vi.fn()
    const folder = renderFile(open2, vi.fn(), true, toggle)
    act(() => folder.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    expect(toggle).toHaveBeenCalledWith('/repo/src')
    expect(open2).not.toHaveBeenCalled()
  })

  it('the menu offers Open on Canvas and Open as Tab', async () => {
    const onFileOpen = vi.fn()
    const showContextMenu = vi.fn().mockResolvedValueOnce('open').mockResolvedValueOnce('open-as-tab')
    ;(window as any).electronAPI = { showContextMenu }
    const row = renderFile(onFileOpen)
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); await Promise.resolve() })
    expect(onFileOpen).toHaveBeenLastCalledWith(['/repo/a.ts'], 'canvas')
    const items = showContextMenu.mock.calls[0][0]
    expect(items.find((item: { id?: string }) => item.id === 'open')).toMatchObject({ label: 'Open on Canvas' })
    expect(items).toContainEqual({ id: 'open-as-tab', label: 'Open as Tab' })
    await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); await Promise.resolve() })
    expect(onFileOpen).toHaveBeenLastCalledWith(['/repo/a.ts'], 'tab')
  })
})
