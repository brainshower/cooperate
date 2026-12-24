// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import type { CodingMessage, ToolMessage } from './codingStore'
import { resetArtifactLists } from '../../renderer/artifacts/artifactList'

const file = vi.hoisted(() => vi.fn())
vi.mock('./activityNavigation', async original => ({
  ...await original<typeof import('./activityNavigation')>(), openActivityFile: file,
}))
const tool = (name: string, args: object, result = {}, id = name): ToolMessage => ({
  type: 'tool', id, toolCallId: id, name, args, result: JSON.stringify(result), status: 'success',
})
const write = tool('write', { path: 'docs/report.md' })
const reply = (text: string, id = 'answer'): CodingMessage => ({ type: 'assistant', text, id, streaming: false })
const sources = [
  { activity: { toolCallId: 'read', turn: 'q' }, source: { kind: 'file', path: 'docs/report.md' } },
  { activity: { toolCallId: 'web', turn: 'q' }, source: { kind: 'web', title: 'Costs', url: 'https://example.org/pricing' } },
  { activity: { toolCallId: 'other', turn: 'q' }, source: { kind: 'file', path: 'data/more.txt' } },
]
const reads = [tool('read', {}), tool('browser_read', {}, {}, 'web'), tool('read', {}, {}, 'other')]
const web = vi.fn()

async function check(messages: CodingMessage[], verify: (host: HTMLElement) => void, details: 'hidden' | 'shown' = 'hidden') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('electronAPI', {
    projectChatReads: async () => sources, openExternalUrl: web,
    artifactList: async () => [{ id: 'art_123456', label: 'Deck', ready: true }],
    onArtifactChanged: () => () => {},
  })
  resetArtifactLists()
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<ChatThread messages={messages} running={false} workspaceId="ws"
      rootPath="/ws" jumpChatId="abc" scrollKey="abc" details={details} />))
    verify(host)
  } finally { act(() => root.unmount()); vi.unstubAllGlobals() }
}

test.each(['hidden', 'shown'] as const)('T-U-26.1.29 text, unique tinted results, sources with details %s', async details => {
  const art = { id: 'art_123456' }
  await check([...reads, write, tool('map_apply', { map: 'Markets' }), tool('board_create', {}, { board: { id: 'brd_123456', name: 'Launch' } }),
    tool('artifact_open', {}, art), tool('artifact_show', {}, art), reply('Done.')], host => {
    const items = [...host.querySelectorAll<HTMLElement>('[data-message-role="assistant"], [data-made-card], [data-sources]')]
    expect(items.map(el => el.dataset.madeCard ?? el.dataset.messageRole ?? 'sources')).toStrictEqual(['assistant', 'document', 'map', 'board', 'artifact', 'sources'])
    expect(items.slice(1,-1).map(el => el.style.getPropertyValue('--hue'))).toStrictEqual(['var(--section-files)', 'var(--section-resources)', 'var(--section-resources)', 'var(--panel-artifact)'])
    expect(host.querySelectorAll('[data-artifact-card]')).toHaveLength(1)
  }, details)
})

test('T-U-26.1.30 drops a standalone path and short label and punctuates a longer lead-in', () =>
  check([write, reply('Updated file:\n\ndocs/report.md\n\nHere is the file I wrote for you:\n\n`report.md`')], host => {
    expect(host.querySelector('[data-message-role="assistant"]')?.textContent).toBe('Here is the file I wrote for you.')
  }))

test('T-U-26.1.31 preserves prose, code and paths outside this turn', () =>
  check([write, reply('See docs/report.md for details.\n\nother/report.md\n\n```\ndocs/report.md\n```'), { type:'user', id:'next', text:'Path?' }, reply('docs/report.md','next-answer')], host => {
    expect(host.querySelector('[data-made-card]')).toBeTruthy()
    expect(host.textContent).toContain('See docs/report.md for details.')
    expect(host.textContent).toContain('other/report.md')
    expect(host.querySelector('pre')?.textContent).toContain('docs/report.md')
    expect(host.querySelector('[data-message-id="next-answer"]')?.textContent).toContain('docs/report.md')
  }))

test('T-U-26.1.33 collapsed muted sources open each file and page', () =>
  check([...reads, reply('Done')], host => {
    const toggle = host.querySelector<HTMLButtonElement>('[data-sources]')!
    expect(toggle?.textContent).toBe('Sources (3)')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.className).toContain('text-muted')
    expect(toggle.querySelectorAll('svg,img')).toHaveLength(1)
    expect(host.querySelectorAll('[data-source-row]')).toHaveLength(0)
    act(() => toggle.click())
    const rows = [...host.querySelectorAll<HTMLButtonElement>('[data-source-row]')]
    expect(rows.map(row => row.textContent)).toStrictEqual(['report.mddocs', 'Costsexample.org', 'more.txtdata'])
    act(() => rows.forEach(row => row.click()))
    expect(file.mock.calls.map(call => call[1])).toStrictEqual(['/ws/docs/report.md', '/ws/data/more.txt'])
    expect(web).toHaveBeenCalledWith('https://example.org/pricing')
  }))

test('T-U-26.1.34 a link in prose contributes no sources', () =>
  check([reply('[Costs](https://example.org/pricing)')], host => {
    expect(host.querySelector('a')?.textContent).toBe('Costs')
    expect(host.querySelector('[data-sources]')).toBeNull()
  }))

test('T-I-26.1.04 scripted turns list their own web and file read records only', () =>
  check([reads[2], reply('Earlier', 'a'), {type:'user', id:'q', text:'Check'}, reads[0], reads[1], reply('Done')], host => {
    const folds = [...host.querySelectorAll<HTMLButtonElement>('[data-sources]')]
    expect(folds.map(el => el.textContent)).toStrictEqual(['Sources (1)', 'Sources (2)'])
    act(() => folds[1].click())
    expect(host.textContent).toContain('Costs')
    expect(host.textContent).toContain('report.md')
    expect(host.textContent).not.toContain('more.txt')
  }))

test('keeps the finished answer card before a hidden delivery',async()=>{
  await check([write,reply('Done'),{type:'user',id:'brief',text:'<cate-release-brief kind="map" id="m"/>\nDetails'}],
    host=>expect(host.querySelector('[data-made-card]')).toBeTruthy())
})

test('keeps answer footers distinct from user rows across detail changes',async()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.stubGlobal('ResizeObserver',class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver',class { observe() {} disconnect() {} })
  const host=document.createElement('div')
  const root=createRoot(host)
  const errors=vi.spyOn(console,'error')
  const messages:CodingMessage[]=['a','b'].flatMap(id=>[
    {type:'user' as const,id,text:'Question '+id},
    tool('write',{path:id+'.md'},{},'write-'+id),reply('Done '+id,'answer-'+id),
  ])
  try {
    for (const details of ['hidden','shown','hidden'] as const) {
      await act(async()=>root.render(<ChatThread messages={messages} details={details} running={false} workspaceId="ws" rootPath="/ws" scrollKey="switch"/>))
      expect(host.querySelectorAll('[data-message-role="user"]')).toHaveLength(2)
      expect(host.querySelectorAll('[data-made-card]')).toHaveLength(2)
    }
    expect(errors.mock.calls.filter(([msg])=>String(msg).includes('same key'))).toHaveLength(0)
  } finally {act(()=>root.unmount());errors.mockRestore();vi.unstubAllGlobals()}
})
