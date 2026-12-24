// Voice Build Spec C-25 (REQ-043): each overview section is its own box with a
// tinted header band in its kind's hue; rows are 30px with 2px between; the
// in-use row keeps the live bar and takes a fill in its section's hue. One
// component for both hosts. jsdom applies no stylesheet, so the box, band and
// row rules are read from globals.css and the markup is checked for what it
// declares inline.
// Test Plan: voice-interface §4.5.3
import React from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { FileEntry, ResourceEntry } from '../../../shared/agentOverview'
import { useSlideOutPrefs } from '../slideout/slideOutPrefs'
import { PiAgentFrame } from '../PiAgentFrame'
import { FilesSection } from './FilesSection'
import { ResourcesSection } from './ResourcesSection'
import { SubAgentsSection } from './SubAgentsSection'
import { SECTION_HUE } from './Section'
import { WS, click, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let views: Rendered[] = []
beforeEach(() => { stubElectron(); localStorage.clear(); useSlideOutPrefs.setState({ collapsed: [] }) })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }

const at = new Date().toISOString()
const file = (filePath: string, marker: FileEntry['marker'], extra: Partial<FileEntry> = {}): FileEntry => ({ path: filePath, marker, writeDeleted: false, lastAt: at, history: [], ...extra })
const resource = (key: string, extra: Partial<ResourceEntry> = {}): ResourceEntry => ({ key, panelId: key.split(':')[1], type: 'terminal', name: 'build', access: 'read', lastAt: at, open: true, history: [], ...extra })
const css = readFileSync(path.resolve('src/renderer/styles/globals.css'), 'utf8')
/** The body of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const match = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(item => item[1].trim() === selector)
  if (!match) throw new Error(`no rule for ${selector}`)
  return match[2].replace(/\s+/g, ' ').trim()
}
const mix = (percent: number) => `color-mix(in srgb, var(--section-hue) ${percent}%, transparent)`

test('T-U-112 each section is a separate box with a header band in the section-* hue for its kind; rows and the in-use row follow the redline', () => {
  seed(overview({
    subAgents: [subAgent({ id: 'a' })],
    resources: [resource('panel:t1', { live: 'write', access: 'write' }), resource('panel:t2')],
    files: [file('/repo/a.md', 'read', { live: 'read' }), file('/repo/b.md', 'edit')],
  }))
  // The hue is bound to the token name, one per kind, on the section itself.
  expect(SECTION_HUE).toStrictEqual({ 'sub-agents': 'section-agents', resources: 'section-resources', files: 'section-files', media: 'section-media', skills: 'section-skills', tools: 'section-tools' })
  const host = show(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
  click(host.querySelector('[data-slideout-button]'))
  const sections = [...host.querySelectorAll<HTMLElement>('section.pi-section')]
  expect(sections.map(section => section.getAttribute('data-section'))).toStrictEqual(['sub-agents', 'resources', 'files'])
  for (const section of sections) {
    const kind = section.getAttribute('data-section') as keyof typeof SECTION_HUE
    expect(section.style.getPropertyValue('--section-hue')).toBe(`var(--${SECTION_HUE[kind]})`)
    // Box: header band, then body; nothing else.
    expect([...section.children].map(child => child.className.split(' ')[0])).toStrictEqual(['pi-section-head', 'pi-section-body'])
    expect(section.querySelector('.pi-section-head [data-section-title]')).not.toBeNull()
    expect(section.querySelector('.pi-section-head [data-section-count]')).not.toBeNull()
  }
  // The stylesheet: the box, the band, the count, the body and the rows.
  expect(rule('.pi-section')).toBe(`margin: 22px 8px 0; border-radius: 9px; border: 1px solid ${mix(30)}; background: ${mix(3.5)}; overflow: hidden;`)
  expect(rule('.pi-section:last-of-type')).toBe('margin-bottom: 18px;')
  expect(rule('.pi-section-head')).toBe(`display: flex; align-items: center; width: 100%; gap: 7px; padding: 9px 10px; text-align: left; background: ${mix(16)}; border-bottom: 1px solid ${mix(28)};`)
  expect(rule('.pi-section[data-section="files"] > .pi-section-head')).toBe(`background: ${mix(14)}; border-bottom-color: ${mix(26)};`)
  expect(rule('.pi-section-head [data-section-title]')).toBe('font-size: 11.5px; font-weight: 600; color: var(--text-primary);')
  expect(rule('.pi-section-head [data-section-count]')).toBe('font-size: 11px; font-weight: 450; color: var(--section-hue);')
  expect(rule('.pi-section-head [data-section-summary]')).toBe('margin-left: auto; font-size: 10.5px; font-weight: 450; color: var(--text-muted);')
  expect(rule('.pi-section-head > span > span > svg')).toBe('color: var(--text-secondary);')
  expect(rule('.pi-section-body')).toBe('display: flex; flex-direction: column; gap: 2px; padding: 6px 6px 8px;')
  expect(rule('.pi-section-body > [data-resource-row] > .pi-row, .pi-section-body > [data-file-row] > .pi-row')).toBe('height: 30px; padding: 7px 8px; border-radius: 6px;')
  expect(rule('.pi-section-body [data-live-bar]')).toBe('top: 7px; bottom: 7px;')
  expect(rule('.pi-section .pi-row[data-live="true"]')).toBe(`background: ${mix(20)}; box-shadow: inset 0 0 0 1px ${mix(33)};`)
  expect(rule('.pi-section[data-section="resources"] .pi-row[data-live="true"]')).toBe(`background: ${mix(22)}; box-shadow: inset 0 0 0 1px ${mix(35)};`)
  // No rule between sections any more: the box replaces the bottom rule.
  expect(rule('.pi-section')).not.toContain('border-bottom')
  expect(css).not.toMatch(/\.pi-section\s*\{[^}]*border-bottom/)
  // The in-use resource and file rows keep the 2px text-primary bar; no inline fill fights the hue.
  const live = [...host.querySelectorAll<HTMLElement>('.pi-row[data-live="true"]')]
  expect(live.map(row => row.closest('[data-section]')!.getAttribute('data-section'))).toStrictEqual(['resources', 'files'])
  for (const row of live) {
    const bar = row.querySelector<HTMLElement>('[data-live-bar]')!
    expect(bar.style.width).toBe('2px')
    expect(bar.style.background).toBe('var(--text-primary)')
    expect(row.style.background).toBe('')
  }
  expect(host.querySelector('.pi-row:not([data-live]) [data-live-bar]')).toBeNull()
  // The sub-agent row is Phase 9's: 30px, padding 0 6px 0 8px.
  const subRow = host.querySelector<HTMLElement>('[data-sub-agent-row] > .pi-row')!
  expect(subRow.style.height).toBe('30px')
  expect(subRow.style.padding).toBe('0px 6px 0px 8px')
})

test('T-U-112 one component, one look: standalone sections carry the same box, band and hue', () => {
  seed(overview({ subAgents: [subAgent({ id: 'a' })], resources: [resource('panel:t1')], files: [file('/repo/a.md', 'read')] }))
  for (const [Section, kind] of [[SubAgentsSection, 'sub-agents'], [ResourcesSection, 'resources'], [FilesSection, 'files']] as const) {
    const host = show(<Section actorId="lead" workspaceId={WS} showAgentName />)
    const section = host.querySelector<HTMLElement>('section.pi-section')!
    expect(section.getAttribute('data-section')).toBe(kind)
    expect(section.style.getPropertyValue('--section-hue')).toBe(`var(--${SECTION_HUE[kind]})`)
    expect(section.querySelector('.pi-section-head')).not.toBeNull()
    expect(section.querySelector('.pi-section-body')).not.toBeNull()
  }
  // The hues are named in Section.tsx only (INV-07): the rows inherit --section-hue.
  const sources = ['ResourcesSection.tsx', 'FilesSection.tsx', 'SubAgentsSection.tsx'].map(name => readFileSync(path.resolve('src/agent/renderer/sections', name), 'utf8'))
  for (const text of sources) expect(text).not.toMatch(/section-(agents|resources|files)/)
})
