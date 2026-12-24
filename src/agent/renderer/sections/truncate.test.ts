// @vitest-environment jsdom
// Test Plan: pi-agent-panel §4.2.6
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fileDisplayParts, splitForMiddleTruncation } from './truncate'
import { FilesSection } from './FilesSection'
import { SubAgentsSection } from './SubAgentsSection'
import { WS, hoverTooltip, seedWorkspace, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
beforeEach(() => { stubElectron(); seedWorkspace() })
afterEach(() => { view?.unmount(); view = undefined })

describe('Truncation rules (REQ-032 AC3)', () => {
  it('T-U-073 middle truncation keeps start and extension; the folder gives way first; fixed parts never shrink; full text in the app Tooltip', () => {
    expect(splitForMiddleTruncation('quarterly-payments-comparison.md')).toStrictEqual({ start: 'quarterly-payments-compar', end: 'ison.md' })
    expect(splitForMiddleTruncation('Makefile')).toStrictEqual({ start: 'Makefile', end: '' })
    expect(fileDisplayParts('/repo/docs/fees/fees-2026.md', '/repo')).toStrictEqual({ name: 'fees-2026.md', folder: 'docs/fees', display: 'docs/fees/fees-2026.md' })
    expect(fileDisplayParts('/elsewhere/notes.txt', '/repo').display).toBe('/elsewhere/notes.txt')
    // The folder shrinks 1000× faster than the name start, down to nothing.

    seed(overview({ files: [{ path: '/repo/docs/fees/quarterly-payments-comparison.md', marker: 'read', writeDeleted: false, lastAt: new Date().toISOString(), history: [] }] }))
    view = render(createElement('div', { 'data-cate-agent-host': 'panel' }, createElement(FilesSection, { actorId: 'lead', workspaceId: WS })))
    const row = view.host.querySelector('[data-file-row]')!
    expect(Number((row.querySelector('[data-file-folder]') as HTMLElement).style.flexShrink)).toBeGreaterThan(Number((row.querySelector('[data-name-start]') as HTMLElement).style.flexShrink))
    expect(view.host.querySelector('[data-section-count]')!.classList.contains('flex-shrink-0')).toBe(true)
    expect((view.host.querySelector('[data-section-title]')!.previousElementSibling as SVGElement).style.flexShrink).toBe('0')
    expect(row.querySelector('[data-name-start]')!.textContent).toBe('quarterly-payments-compar')
    expect((row.querySelector('[data-name-end]') as HTMLElement).style.flexShrink).toBe('0')
    expect((row.querySelector('[data-file-folder]') as HTMLElement).textContent).toBe('docs/fees/')
    for (const marker of row.querySelectorAll<HTMLElement>('[data-access-marker]')) expect(marker.className).toContain('flex-shrink-0')
    expect(row.querySelector('[title]')).toBeNull()
    expect(hoverTooltip(row.querySelector('[data-file-label]')!)).toBe('/repo/docs/fees/quarterly-payments-comparison.md')
    view.unmount()

    seed(overview({ subAgents: [subAgent({ id: 'a', name: 'Adyen fee and settlement researcher', status: 'needs-input' })] }))
    view = render(createElement(SubAgentsSection, { actorId: 'lead', workspaceId: WS }))
    const summary = view.host.querySelector<HTMLElement>('[data-section-summary]')!
    expect(summary.classList.contains('flex-shrink-0')).toBe(true)
    expect(summary.parentElement!.classList.contains('flex-wrap')).toBe(true)
    expect(summary.parentElement!.classList.contains('overflow-hidden')).toBe(true)
    expect(summary.parentElement!.style.height).toBe('17px')
    const name = view.host.querySelector<HTMLElement>('[data-sub-agent-name]')!
    expect(name.className).toContain('truncate')
    expect(name.className).toContain('min-w-0')
    expect(view.host.querySelector<HTMLElement>('[data-panel-needs-input]')!.className).toContain('shrink-0')
    expect(hoverTooltip(name)).toBe('Adyen fee and settlement researcher')
  })
})
