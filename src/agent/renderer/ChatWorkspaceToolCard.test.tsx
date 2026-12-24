import { BRAND } from '../../shared/brand'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { ToolMessage } from './codingStore'
import { WorkspaceToolCard, workspaceCardLine, SEARCH_CARD_FILE_CAP } from './ChatWorkspaceToolCard'
import { MessageRow } from './ChatMessageRow'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const tool = (name: string, args: Record<string, unknown>, result?: unknown, status: ToolMessage['status'] = 'success'): ToolMessage =>
  ({ type: 'tool', id: name, toolCallId: `${name}-call`, name, args, status, ...(result === undefined ? {} : { result: JSON.stringify(result) }) })
const hits = (files: number, perFile = 1) => Array.from({ length: files }, (_, file) => Array.from({ length: perFile }, (_, hit) =>
  ({ path: `/ws/docs/file-${String(file).padStart(2, '0')}.pdf`, section: `p${hit + 1}`, sectionLabel: `p. ${hit + 1}`, snippet: `snippet ${file}.${hit}` }))).flat()
const line = () => [...host.querySelectorAll('.activity-row')][0]?.textContent
const expand = () => act(() => { host.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

test('T-U-12.1.W5.01 search card: query exactly, distinct files in the returned hits, + when more pages exist', () => {
  const query = 'late "payment" penalty'
  expect(workspaceCardLine(tool('workspace_search', { query }, { hits: hits(3, 2), stats: {} }))).toStrictEqual({ verb: 'Searched', summary: `workspace "${query}" · 3 files` })
  expect(workspaceCardLine(tool('workspace_search', { query }, { hits: hits(3, 2), stats: {}, cursor: '20' })).summary).toBe(`workspace "${query}" · 3+ files`)
  expect(workspaceCardLine(tool('workspace_search', { query }, { hits: hits(1), stats: {} })).summary).toBe(`workspace "${query}" · 1 file`)
  expect(workspaceCardLine(tool('workspace_search', { query }, undefined, 'running')).summary).toBe(`workspace "${query}"`)
  act(() => root.render(<WorkspaceToolCard msg={tool('workspace_search', { query }, { hits: hits(3, 2), stats: {} })} />))
  expect(line()).toBe(`Searched“${query}”workspace · 3 files`)
})

test('T-U-12.1.W5.02 read card names the file and the section label; outline card counts sections', () => {
  const read = tool('workspace_read', { path: 'docs/Supplier Contract.pdf', section: 'p2' }, { sourcePath: '/ws/docs/Supplier Contract.pdf', format: 'pdf', text: 'Penalties apply.', sections: [{ section: 'p2', label: 'p. 2', kind: 'page' }] })
  expect(workspaceCardLine(read)).toStrictEqual({ verb: 'Read', summary: 'Supplier Contract.pdf · p. 2' })
  expect(workspaceCardLine(tool('workspace_read', { path: 'notes.docx' }, { sourcePath: '/ws/notes.docx', format: 'docx', text: 'x', sections: [] })).summary).toBe('notes.docx')
  const outline = tool('workspace_outline', { path: 'docs/Supplier Contract.pdf' }, { sections: [{ section: 'p1', label: 'p. 1', kind: 'page' }, { section: 'p2', label: 'p. 2', kind: 'page' }], metadata: { sourcePath: '/ws/docs/Supplier Contract.pdf', format: 'pdf' } })
  expect(workspaceCardLine(outline)).toStrictEqual({ verb: 'Outlined', summary: 'Supplier Contract.pdf · 2 sections' })
  act(() => root.render(<WorkspaceToolCard msg={read} />))
  expect(line()).toBe('ReadSupplier Contract.pdfdocsp. 2')
  expand()
  expect(host.textContent).toContain('Penalties apply.')
  act(() => root.render(<WorkspaceToolCard msg={outline} />))
  expect(line()).toBe('OutlinedSupplier Contract.pdfdocs2 sections')
})

test('T-U-12.1.W6.01 expanded search card lists at most 10 files, first snippet each, then the rerun line; never the whole list', () => {
  const query = 'renewal terms'
  act(() => root.render(<WorkspaceToolCard msg={tool('workspace_search', { query }, { hits: hits(14, 2), stats: {} })} />))
  expand()
  const files = host.querySelectorAll('[data-testid="workspace-search-file"]')
  expect(SEARCH_CARD_FILE_CAP).toBe(10)
  expect(files).toHaveLength(10)
  expect(files[0].querySelector('[data-activity-subject]')!.textContent).toBe('file-00.pdf')
  expect(files[0].textContent).toContain('snippet 0.0')
  expect(host.textContent).not.toContain('snippet 0.1')
  expect(host.textContent).not.toContain('file-10.pdf')
  expect(host.querySelector('[data-testid="workspace-search-more"]')!.textContent).toBe(`and 4 more files — search "${query}" in ${BRAND.name} to see all`)
})

test('T-U-12.1.W6.02 no rerun line at 10 files or fewer; with more pages the line still offers the rerun', () => {
  act(() => root.render(<WorkspaceToolCard msg={tool('workspace_search', { query: 'q' }, { hits: hits(10), stats: {} })} />))
  expand()
  expect(host.querySelectorAll('[data-testid="workspace-search-file"]')).toHaveLength(10)
  expect(host.querySelector('[data-testid="workspace-search-more"]')).toBeNull()
  act(() => root.unmount()); root = createRoot(host)
  act(() => root.render(<WorkspaceToolCard msg={tool('workspace_search', { query: 'q' }, { hits: hits(12), stats: {}, cursor: '20' })} />))
  expand()
  expect(host.querySelector('[data-testid="workspace-search-more"]')!.textContent).toBe(`and 2+ more files — search "q" in ${BRAND.name} to see all`)
})

test('T-U-12.1.W6.03 expanded outline lists the sections; a failed call shows its error', () => {
  act(() => root.render(<WorkspaceToolCard msg={tool('workspace_outline', { path: 'deck.pptx' }, { sections: [{ section: 's1', label: 'Slide 1: Intro', kind: 'slide' }], metadata: { sourcePath: '/ws/deck.pptx', format: 'pptx' } })} />))
  expand()
  expect(host.querySelector('[data-testid="workspace-outline-sections"]')!.textContent).toBe('Slide 1: Intros1')
  act(() => root.unmount()); root = createRoot(host)
  act(() => root.render(<WorkspaceToolCard msg={{ ...tool('workspace_read', { path: 'gone.pdf' }), status: 'error', error: 'Path outside workspace' }} />))
  expand()
  expect(host.textContent).toContain('Path outside workspace')
})

test('T-U-12.1.W5.03 the chat row renders workspace tools with the workspace card', () => {
  act(() => root.render(<MessageRow msg={tool('workspace_search', { query: 'q' }, { hits: hits(2), stats: {} })} isLast={false} />))
  expect(line()).toBe('Searched“q”workspace · 2 files')
})

test('shows 5 files at first, marks files the agent read, and reads terminal workspace searches', async () => {
  const { AgentReadsContext } = await import('./SearchParts')
  const { agentReads } = await import('./searchActivity')
  const { ActivityNavigationProvider } = await import('./activityNavigation')
  const reads = agentReads([{ type: 'tool', id: 'r', toolCallId: 'r', name: 'read', args: { path: '/ws/docs/file-01.pdf' }, status: 'success' }])
  const terminal: ToolMessage = { type: 'tool', id: 'b', toolCallId: 'b', name: 'bash', args: { command: 'cooperate workspace search "renewal terms" --literal' }, status: 'success',
    result: JSON.stringify({ hits: hits(7), stats: {} }) + '\n' }
  act(() => root.render(<ActivityNavigationProvider workspaceId="ws" rootPath="/ws"><AgentReadsContext.Provider value={reads}><MessageRow msg={terminal} isLast={false} /></AgentReadsContext.Provider></ActivityNavigationProvider>))
  expect(line()).toBe('Searched“renewal terms”workspace · 7 files')
  act(() => { host.querySelector('.activity-chevron')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(host.querySelector('[data-search-command]')!.textContent).toContain('cooperate workspace search')
  const files = [...host.querySelectorAll<HTMLElement>('[data-testid="workspace-search-file"]')]
  expect(files.filter(file => !file.hidden)).toHaveLength(5)
  expect(files.map(file => !!file.querySelector('[data-read-by-agent]'))).toStrictEqual([false, true, false, false, false, false, false])
  act(() => { host.querySelector('[data-search-show-more]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  expect(files.filter(file => !file.hidden)).toHaveLength(7)
})

test('T-E-032: an artifact result is not drawn as a file row, and the files beside it are listed and counted as before', () => {
  const artifactHit = { path: '', section: '', sectionLabel: '', snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } }
  const twin = { ...artifactHit, artifact: { id: 'art_4d5e6f', label: 'Vendor shortlist' } }
  const msg = tool('workspace_search', { query: 'vendor' }, { hits: [artifactHit, ...hits(2), twin], stats: {} })
  expect(workspaceCardLine(msg).summary).toBe('workspace "vendor" · 2 files')
  act(() => root.render(<WorkspaceToolCard msg={msg} />))
  expand()
  const files = [...host.querySelectorAll('[data-testid="workspace-search-file"]')]
  expect(files.map(file => file.querySelector('[data-activity-subject]')!.textContent)).toStrictEqual(['file-00.pdf', 'file-01.pdf'])
  expect(files.every(file => file.querySelector('[data-activity-subject]')!.textContent!.trim() !== '')).toBe(true)
})
