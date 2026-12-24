// Test Plan: pi-agent-panel §4.2.6
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FileEntry, ResourceEntry } from '../../../shared/agentOverview'
import { SubAgentsSection } from './SubAgentsSection'
import { ResourcesSection } from './ResourcesSection'
import { FilesSection, filesSummary } from './FilesSection'
import { useSlideOutPrefs } from '../slideout/slideOutPrefs'
import { PiAgentFrame } from '../PiAgentFrame'
import { WS, click, overview, render, seed, stubElectron, subAgent, type Rendered } from '../test-support/overviewFixtures'

let views: Rendered[] = []
beforeEach(() => { stubElectron(); localStorage.clear(); useSlideOutPrefs.setState({ collapsed: [] }) })
afterEach(() => { views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }

const at = new Date().toISOString()
const file = (path: string, marker: FileEntry['marker'], extra: Partial<FileEntry> = {}): FileEntry => ({ path, marker, writeDeleted: false, lastAt: at, history: [], ...extra })
const resource = (key: string, extra: Partial<ResourceEntry> = {}): ResourceEntry => ({ key, panelId: key.split(':')[1], type: 'terminal', name: 'build', access: 'read', lastAt: at, open: true, history: [], ...extra })

describe('Sections as standalone components (REQ-032)', () => {
  it('T-U-072 each section renders nothing when empty, names its agent standalone, and keeps its summary when collapsed', () => {
    seed(overview())
    for (const Section of [SubAgentsSection, ResourcesSection, FilesSection]) {
      expect(show(<Section actorId="lead" workspaceId={WS} />).innerHTML).toBe('')
    }
    seed(overview({
      subAgents: [subAgent({ id: 'a', status: 'needs-input' }), subAgent({ id: 'b', status: 'failed' }), subAgent({ id: 'c' })],
      resources: [resource('panel:t1', { live: 'write', access: 'write' }), resource('panel:t2')],
      files: [file('/repo/a.md', 'read'), file('/repo/b.md', 'read'), file('/repo/c.md', 'write'), file('/repo/d.md', 'edit'), file('/repo/e.md', 'edit'), file('/repo/f.md', 'deleted')],
    }))
    // Outside any slide-out, standalone: the title names the agent.
    const sub = show(<SubAgentsSection actorId="lead" workspaceId={WS} showAgentName />)
    expect(sub.querySelector('[data-section-title]')!.textContent).toBe('Sub-agents · Lead')
    expect(sub.querySelector('[data-section-count]')!.textContent).toBe('3')
    const chips = [...sub.querySelectorAll('[data-section-summary] [data-small-chip]')]
    expect(chips.map(chip => [chip.getAttribute('data-small-chip'), chip.textContent])).toStrictEqual([['needs-input', '1'], ['failed', '1']])
    const resources = show(<ResourcesSection actorId="lead" workspaceId={WS} showAgentName />)
    expect(resources.querySelector('[data-section-title]')!.textContent).toBe('Resources · Lead')
    expect(resources.querySelector('[data-section-summary]')!.textContent).toBe('W1 in use')
    const files = show(<FilesSection actorId="lead" workspaceId={WS} showAgentName />)
    expect(files.querySelector('[data-section-summary]')!.textContent).toBe('2 read · 1 write · 2 edit · 1 deleted')
    click(files.querySelector('[data-section="files"] > button'))
    expect(files.querySelector('[data-section-body]')).toBeNull()
    expect(files.querySelector('[data-section-summary]')!.textContent).toBe('2 read · 1 write · 2 edit · 1 deleted')
    act(() => seed(overview({ subAgents: [subAgent({ id: 'only-question', status: 'needs-input' })] })))
    expect([...sub.querySelectorAll('[data-section-summary] [data-small-chip]')].map(chip => chip.getAttribute('data-small-chip'))).toStrictEqual(['needs-input'])
    act(() => seed(overview({ subAgents: [subAgent({ id: 'only-failure', status: 'failed' })] })))
    expect([...sub.querySelectorAll('[data-section-summary] [data-small-chip]')].map(chip => chip.getAttribute('data-small-chip'))).toStrictEqual(['failed'])
    // Zero counts are omitted; no chips without needs input or failure.
    expect(filesSummary([file('/x', 'edit')])).toBe('1 edit')
    act(() => seed(overview({ subAgents: [subAgent({ id: 'c' })], resources: [resource('panel:t2')] })))
    expect(sub.querySelector('[data-section-summary]')).toBeNull()
    expect(resources.querySelector('[data-section-summary]')).toBeNull()
  })

  it('T-U-104 inside the slide-out, under the header, a section title omits the agent name', () => {
    seed(overview({ subAgents: [subAgent({ id: 'a' })], files: [file('/repo/a.md', 'read')] }))
    const host = show(<PiAgentFrame workspaceId={WS} actorId="lead"><div /></PiAgentFrame>)
    click(host.querySelector('[data-slideout-button]'))
    const titles = [...host.querySelectorAll('[data-section-title]')].map(title => title.textContent)
    expect(titles).toStrictEqual(['Sub-agents', 'Files'])
  })
})
