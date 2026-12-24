import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
vi.mock(import('./navigation'), async importOriginal => ({ ...await importOriginal<typeof import('./navigation')>(), performAction: vi.fn(async () => true), openFile: vi.fn(async () => {}) }))
import { openFile, performAction } from './navigation'
import type { FileEntry, ResourceEntry } from '../../../shared/agentOverview'
import { panelLabel } from '../../../shared/i18n/labels'
import { ResourcesSection, resourceTypeWord } from './ResourcesSection'
import { fileMenu, FilesSection } from './FilesSection'
import { WS, overview, render, seed, seedWorkspace, stubElectron, type Rendered } from '../test-support/overviewFixtures'

let views: Rendered[] = []
let api: ReturnType<typeof stubElectron>
beforeEach(() => { api = stubElectron(); seedWorkspace(); vi.mocked(performAction).mockClear(); vi.mocked(openFile).mockClear() })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }

const at = new Date().toISOString()
const file = (path: string, marker: FileEntry['marker'], extra: Partial<FileEntry> = {}): FileEntry => ({ path, marker, writeDeleted: false, lastAt: at, history: [], ...extra })
const resource = (key: string, extra: Partial<ResourceEntry> = {}): ResourceEntry => ({ key, panelId: key.split(':')[1], type: 'terminal', name: 'build', access: 'read', lastAt: at, open: true, history: [], ...extra })
const markers = (element: Element) => [...element.querySelectorAll<HTMLElement>('[data-access-marker]')].map(marker => `${marker.textContent}${marker.getAttribute('data-live') ? '*' : ''}`)

describe('Resources and Files sections (REQ-034)', () => {
  it('T-U-076 markers are monochrome, outlined for history and filled when live; rows read "Type · name"; write·deleted; renamed note; the native menu', async () => {
    seed(overview({
      resources: [resource('panel:t1', { live: 'write', access: 'write' }), resource('board:b1', { type: 'kanban', name: 'Launch', panelId: undefined })],
      files: [
        file('/repo/docs/a.md', 'read'), file('/repo/b.md', 'write', { live: 'write' }), file('/repo/c.md', 'edit'), file('/repo/d.md', 'deleted'),
        file('/repo/tmp.md', 'write', { writeDeleted: true }), file('/repo/docs/fees.md', 'edit', { renamedFrom: '/repo/docs/fees-draft.md' }),
      ],
    }))
    const resources = show(<ResourcesSection actorId="lead" workspaceId={WS} />)
    const rows = [...resources.querySelectorAll('[data-resource-row]')]
    expect(rows.map(row => row.querySelector('[data-resource-name]')!.textContent)).toStrictEqual(['Terminal · build', 'Board · Launch'])
    expect(markers(rows[0])).toStrictEqual(['W*'])
    expect(markers(rows[1])).toStrictEqual(['R'])
    expect(rows[0].querySelector('[data-live-bar]')).not.toBeNull()
    expect(rows[1].querySelector('[data-live-bar]')).toBeNull()
    const files = show(<FilesSection actorId="lead" workspaceId={WS} />)
    const fileRow = (path: string) => files.querySelector(`[data-file-row="${path}"]`)!
    expect(markers(fileRow('/repo/docs/a.md'))).toStrictEqual(['R'])
    expect(markers(fileRow('/repo/b.md'))).toStrictEqual(['W*'])
    expect(markers(fileRow('/repo/c.md'))).toStrictEqual(['E'])
    expect(markers(fileRow('/repo/d.md'))).toStrictEqual(['D'])
    expect(markers(fileRow('/repo/tmp.md'))).toStrictEqual(['W', 'D'])
    const deleted = fileRow('/repo/d.md').querySelector<HTMLElement>('[data-file-name]')!
    expect([deleted.style.textDecoration, deleted.style.color]).toStrictEqual(['line-through', 'var(--text-muted)'])
    expect(fileRow('/repo/docs/fees.md').querySelector('[data-renamed-from]')!.textContent).toBe('renamed from docs/fees-draft.md')
    for (const marker of [...resources.querySelectorAll<HTMLElement>('[data-access-marker]'), ...files.querySelectorAll<HTMLElement>('[data-access-marker]')]) {
      const style = marker.getAttribute('style')!
      expect(style).not.toMatch(/--status-|--git-/)
      expect(marker.style.height).toBe('16px')
      if (marker.getAttribute('data-live')) expect(marker.style.background).toBe('var(--text-primary)')
      else expect([marker.style.background, marker.style.border]).toStrictEqual(['transparent', '1px solid var(--border-strong)'])
    }

    // Right-click and the ⋯ button open the native menu: Open on canvas, then Open as tab.
    expect(fileMenu().map(item => item.label)).toStrictEqual(['Open on canvas', 'Open as tab'])
    api.showContextMenu.mockResolvedValueOnce('open-as-tab')
    await act(async () => { fileRow('/repo/c.md').querySelector('[role="button"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    expect(api.showContextMenu).toHaveBeenLastCalledWith(fileMenu())
    expect(openFile).toHaveBeenCalledWith(WS, '/repo/c.md', 'lead-panel', true)
    api.showContextMenu.mockResolvedValueOnce('open-on-canvas')
    expect(fileRow('/repo/c.md').querySelector('[data-file-more]')!.classList.contains('pi-row-hover')).toBe(true)
    await act(async () => { (fileRow('/repo/c.md').querySelector('[data-file-more]') as HTMLElement).click() })
    expect(api.showContextMenu).toHaveBeenCalledTimes(2)
    expect(performAction).toHaveBeenLastCalledWith({ kind: 'open-file', path: '/repo/c.md' }, { workspaceId: WS, rootPath: '/repo', agentPanelId: 'lead-panel' })
  })

  it('T-U-077 a terminal-hosted agent has neither section', () => {
    seed(overview({ actor: { id: 'lead', name: 'Lead', host: 'terminal', workspaceId: WS, color: '#3b82f6' }, resources: [resource('panel:t1')], files: [file('/repo/a.md', 'read')] }))
    expect(show(<ResourcesSection actorId="lead" workspaceId={WS} />).innerHTML).toBe('')
    expect(show(<FilesSection actorId="lead" workspaceId={WS} />).innerHTML).toBe('')
  })

  it('T-U-125 the Type word is the panel label (a board reads "Board"); a closed resource shows a muted "closed", an open one does not', () => {
    expect(resourceTypeWord('kanban')).toBe('Board')
    for (const type of ['terminal', 'browser', 'editor', 'map', 'document'] as const) expect(resourceTypeWord(type)).toBe(panelLabel(type))
    seed(overview({ resources: [resource('panel:t1', { open: true }), resource('panel:t2', { type: 'browser', name: 'stripe.com', open: false, closedAt: at })] }))
    const host = show(<ResourcesSection actorId="lead" workspaceId={WS} />)
    const [open, closed] = [...host.querySelectorAll('[data-resource-row]')]
    expect(open.querySelector('[data-resource-closed]')).toBeNull()
    const label = closed.querySelector<HTMLElement>('[data-resource-closed]')!
    expect([label.textContent, label.style.color]).toStrictEqual(['closed', 'var(--text-muted)'])
    expect(closed.querySelector('[data-resource-name]')!.textContent).toBe('Browser · stripe.com')
  })

  it('T-U-042 an artifact row reads "Artifact · <label>" with the prefix muted and the artifact glyph; a click opens it, and a deleted one expands its record', async () => {
    seed(overview({ resources: [
      resource('artifact:art_1a2b3c', { type: 'artifact', name: 'Vendor comparison', panelId: undefined, open: false, access: 'write' }),
      resource('artifact:art_2b3c4d', { type: 'artifact', name: 'Old chart', panelId: undefined, open: false, gone: true }),
    ] }))
    const host = show(<ResourcesSection actorId="lead" workspaceId={WS} />)
    const [live, gone] = [...host.querySelectorAll('[data-resource-row]')]
    expect(live.getAttribute('data-resource-row')).toBe('artifact:art_1a2b3c')
    expect(live.querySelector('[data-resource-name]')!.textContent).toBe('Artifact · Vendor comparison')
    const prefix = live.querySelector<HTMLElement>('[data-resource-type]')!
    expect([prefix.textContent, prefix.style.color]).toStrictEqual(['Artifact · ', 'var(--text-muted)'])
    expect(live.querySelector<SVGElement>('svg')!.style.color).toBe('var(--panel-artifact, var(--text-muted))')
    expect(live.querySelector('[role="button"]')!.getAttribute('aria-expanded')).toBeNull()
    await act(async () => { live.querySelector<HTMLElement>('[role="button"]')!.click() })
    expect(performAction).toHaveBeenCalledWith({ kind: 'reopen-artifact', artifactId: 'art_1a2b3c' }, expect.objectContaining({ workspaceId: WS }))
    vi.mocked(performAction).mockClear()
    expect(gone.querySelector('[role="button"]')!.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { gone.querySelector<HTMLElement>('[role="button"]')!.click() })
    expect(performAction).not.toHaveBeenCalled()
    expect(gone.querySelector('[role="button"]')!.getAttribute('aria-expanded')).toBe('true')
    expect(gone.querySelector('[data-record-why]')!.textContent).toBe("The artifact was deleted, so it can't be opened.")
  })
})

// Video Support Test Plan §4.2.1 (REQ-003, Build Spec C-1): a media file the
// agent used shows the same glyph as its tab.
test('T-I-001 (Video Support) a video resource row shows FileVideo and an audio one FileAudio', async () => {
  const { FileVideo, FileAudio } = await import('@phosphor-icons/react')
  const plain = (Icon: React.ComponentType) => show(<Icon />).querySelector('svg')!.innerHTML
  const video = plain(FileVideo)
  const audio = plain(FileAudio)
  seed(overview({ resources: [
    resource('panel:v1', { type: 'document', name: 'colors.mp4', filePath: '/repo/rec/colors.mp4' }),
    resource('panel:a1', { type: 'document', name: 'tone.m4a', filePath: '/repo/rec/tone.m4a' }),
  ] }))
  const rows = [...show(<ResourcesSection actorId="lead" workspaceId={WS} />).querySelectorAll('[data-resource-row]')]
  expect(rows.map(row => row.querySelector('svg')!.innerHTML)).toStrictEqual([video, audio])
})
