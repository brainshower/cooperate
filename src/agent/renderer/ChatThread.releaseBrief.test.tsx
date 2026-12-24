// @vitest-environment jsdom
// Artifacts REQ-029.8 (T-U-062): a release brief is for the agent. The chat
// leaves it out, live and after it is reopened from saved history (both reach
// the thread as a user message), for artifacts, boards and maps alike.
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatThread } from './ChatThread'
import type { CodingMessage } from './codingStore'
import { composeBrief } from '../../main/nodes/release'
import { composeArtifactBrief } from '../../main/artifacts/artifactRelease'
import { composeItemBrief } from '../../main/extensionData/release'
import { isReleaseBrief, releaseBriefMarker, withReleaseBriefMarker } from '../../shared/releaseBriefMarker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const artifactBrief = composeArtifactBrief({ id: 'art_1a2b3c', label: 'Launch checklist', actor: 'human:process', at: '2026-11-11T14:02:00Z', note: 'Ravi confirmed the review' })
const nodeBrief = (kind: 'board' | 'map') => composeBrief({
  kind, config: { id: `${kind}_abc123`, name: 'Sprint 12', owner: 'agent:owner' }, actor: 'human:process', at: '2026-11-11T14:02:00Z', cursor: '2026-11-11:9',
  note: 'Focus on Auth', items: [{ id: 'c1', title: 'Card', verb: 'edited' }],
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

const show = (messages: CodingMessage[]) => act(() => root.render(<ChatThread messages={messages} running={false} scrollKey="release-brief" />))
const userRows = () => host.querySelectorAll('[data-message-role="user"]')

describe('release briefs in the chat', () => {
  it.each([
    ['artifact', withReleaseBriefMarker('artifact', 'art_1a2b3c', artifactBrief)],
    ['board', withReleaseBriefMarker('board', 'board_abc123', nodeBrief('board'))],
    ['map', withReleaseBriefMarker('map', 'map_abc123', nodeBrief('map'))],
  ])('T-U-062 a marked %s brief shows nothing, and the agent\'s reply shows', (_kind, brief) => {
    show([
      { type: 'user', id: 'before', text: 'Build me a checklist' },
      { type: 'user', id: 'brief', text: brief },
      { type: 'assistant', id: 'reply', text: 'Thanks, I have noted the changes.' } as CodingMessage,
    ])
    expect(userRows()).toHaveLength(1)
    expect(host.querySelector('[data-message-id="brief"]')).toBeNull()
    expect(host.textContent).not.toContain('review-released')
    expect(host.textContent).not.toContain('cate-release-brief')
    expect(host.textContent).not.toContain('Ravi confirmed the review')
    expect(host.textContent).toContain('Build me a checklist')
    expect(host.textContent).toContain('Thanks, I have noted the changes.')
  })

  it('T-U-139 an extension item’s release brief shows nothing in the chat, and the agent’s reply shows (Extensions REQ-055.2)', () => {
    const brief = composeItemBrief({ item: { id: 'itm_1a2b3c', name: 'Vendor renewal' }, at: '2026-11-12T15:42:10.000Z', cursor: '2026-11-12T15:00:00.000Z',
      note: 'The two new ones came out of today’s call', summary: { added: [{ kind: 'note', count: 2 }], changed: [], removed: [], item: false } })
    show([
      { type: 'user', id: 'before', text: 'Keep track of the renewal' },
      { type: 'user', id: 'brief', text: withReleaseBriefMarker('item', 'itm_1a2b3c', brief) },
      { type: 'assistant', id: 'reply', text: 'I see the two notes from the call.' } as CodingMessage,
    ])
    expect(userRows()).toHaveLength(1)
    expect(host.querySelector('[data-message-id="brief"]')).toBeNull()
    for (const hidden of ['review-released', 'cate-release-brief', 'data_history', 'The two new ones']) expect(host.textContent).not.toContain(hidden)
    expect(host.textContent).toContain('I see the two notes from the call.')
  })

  it('T-U-062 a brief that is the only message leaves the thread without a user row', () => {
    show([{ type: 'user', id: 'brief', text: withReleaseBriefMarker('artifact', 'art_1a2b3c', artifactBrief) }])
    expect(userRows()).toHaveLength(0)
  })

  it('T-U-062 a chat that a Send had to start shows only the agent\'s reply: no line for the brief, live or from history', () => {
    show([
      { type: 'user', id: 'brief', text: withReleaseBriefMarker('artifact', 'art_1a2b3c', artifactBrief) },
      { type: 'assistant', id: 'reply', text: 'Thanks, I have noted the changes.' } as CodingMessage,
    ])
    expect(host.querySelector('[data-message-id="brief"]')).toBeNull()
    expect(host.querySelectorAll('[data-message-role="system"]')).toHaveLength(0)
    expect(host.textContent).not.toContain('Chat started')
    expect(host.textContent).toContain('Thanks, I have noted the changes.')
  })

  it('T-U-062 ordinary user messages that mention or quote a brief are shown', () => {
    const quoted = `Why did I get this?\n${withReleaseBriefMarker('board', 'board_abc123', nodeBrief('board'))}`
    show([
      { type: 'user', id: 'mention', text: 'What does review-released mean?' },
      { type: 'user', id: 'unmarked', text: artifactBrief },
      { type: 'user', id: 'quoted', text: quoted },
      { type: 'user', id: 'no-newline', text: releaseBriefMarker('artifact', 'art_1a2b3c') },
      { type: 'user', id: 'other-kind', text: '<cate-release-brief kind="deck" id="x"/>\nreview-released' },
    ])
    expect(userRows()).toHaveLength(5)
    expect(host.textContent).toContain('What does review-released mean?')
    expect(host.textContent).toContain('Why did I get this?')
  })

  it('T-U-062 an assistant message that starts with the marker is not hidden', () => {
    show([{ type: 'assistant', id: 'reply', text: `${releaseBriefMarker('map', 'map_abc123')}\nquoted back` } as CodingMessage])
    expect(host.textContent).toContain('quoted back')
  })
})

describe('the release brief marker', () => {
  it('T-U-062 the marker is one line before the brief, and the brief the agent reads is unchanged after it', () => {
    for (const kind of ['board', 'map'] as const) {
      const brief = nodeBrief(kind)
      const marked = withReleaseBriefMarker(kind, `${kind}_abc123`, brief)
      expect(isReleaseBrief(marked)).toBe(true)
      expect(marked.split('\n')[0]).toBe(`<cate-release-brief kind="${kind}" id="${kind}_abc123"/>`)
      expect(marked.slice(marked.indexOf('\n') + 1)).toBe(brief)
      expect(brief.startsWith('review-released\n')).toBe(true)
    }
  })

  it('T-U-062 an id with markup characters cannot break out of the marker', () => {
    const marked = withReleaseBriefMarker('artifact', 'a"/>\n<x b="', 'review-released')
    expect(marked.split('\n')[0]).not.toContain('"/><')
    expect(isReleaseBrief('review-released\nartifact: art_1a2b3c')).toBe(false)
    expect(isReleaseBrief(` ${withReleaseBriefMarker('artifact', 'art_1a2b3c', 'x')}`)).toBe(false)
  })
})
