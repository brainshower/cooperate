// jsdom: the copy action (REQ-032 AC1–4, REQ-034) over injected reads — the
// capture goes through the pipeline (held/broadcast via `send`), the floating
// readout is untouched, main is asked to write, and the notice matches the
// outcome. Reads are injected through `liveReads` mocking.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState } from '../../shared/types'
import { buildContextHtml, buildContextToken, parseContextToken, type CaptureRecord } from '../../shared/contextCapture'
import { readContextPayloadsFromHtml } from '../../agent/renderer/contextAttachments'
import { artifactContributor } from './contributors/artifact'
import { defineContributor, type ContextContributor } from './contributors/contributor'
import type { CaptureReads } from './capture'
import { useTransientNoticeStore } from '../ui/transientNoticeStore'

const h = vi.hoisted(() => ({
  reads: null as unknown as CaptureReads,
  contextCopy: vi.fn(async () => ({ ok: true, text: 'x' })),
}))
vi.mock('./liveReads', () => ({ liveReads: () => h.reads }))

import { copyContextReference, runContextAction, showContextReadout } from './actions'
import { resetCaptureSequence } from './capture'
import { registerPinnedReadout, resetPinnedReadouts, useCaptureStore } from './captureStore'

const board: PanelState = { id: 'p-2', type: 'kanban', title: 'Plan', isDirty: false, owner: null, creatorActorId: 'human:me', boardId: 'b-1' }
const readout: PanelState = { id: 'p-9', type: 'contextReadout', title: 'Context Capture', isDirty: false, owner: null, creatorActorId: 'human:me' }
const artifact: PanelState = { id: 'p-10', type: 'artifact', title: 'Quarterly results', isDirty: false, owner: null, creatorActorId: 'human:me', artifactId: 'art_10' }
const cardContributor: ContextContributor = defineContributor({
  kind: 'board',
  identity: () => ({ kind: 'board', id: 'b-1', label: 'Plan' }),
  deepen: (_p, _c, identity) => ({ levels: [identity, { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary', detail: { truncated: false } }] }),
})
const contributors: Partial<Record<PanelState['type'], ContextContributor | 'none'>> = {
  artifact: artifactContributor,
  contextReadout: 'none',
  kanban: cardContributor,
}

function makeReads(active: PanelState): CaptureReads & { sent: CaptureRecord[] } {
  const sent: CaptureRecord[] = []
  return {
    sent,
    now: () => '2026-09-22T10:00:00.000Z',
    windowId: () => 3,
    workspace: () => ({ id: 'ws', name: 'Cate' }),
    activePanel: () => active,
    panelById: () => null,
    contributorFor: (type) => contributors[type],
    location: () => null,
    selection: () => null,
    panelElement: () => null,
    send: (record) => { sent.push(record) },
  }
}

beforeEach(() => {
  resetCaptureSequence()
  useCaptureStore.setState({ lastRecord: null, floating: null, generation: 0 })
  useTransientNoticeStore.setState({ notice: null })
  resetPinnedReadouts()
  h.contextCopy.mockReset().mockResolvedValue({ ok: true, text: 'x' })
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { contextCopy: h.contextCopy } })
})
afterEach(() => { vi.restoreAllMocks() })

describe('copyContextReference (REQ-032)', () => {
  it('captures through the pipeline, sends the record to main as source "copy", asks main to write, leaves the floating readout alone and shows the success notice', async () => {
    const floating: CaptureRecord = { envelope: { capturedAt: 'earlier', path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }], rendering: { windowId: 3, panel: null, location: null } }, seq: 0, source: 'readout', assemblyMs: 1, windowId: 3, readoutFocused: false }
    useCaptureStore.setState({ floating })
    h.reads = makeReads(board)
    await runContextAction('contextCopy')
    const reads = h.reads as ReturnType<typeof makeReads>
    expect(reads.sent).toHaveLength(1)
    expect(reads.sent[0].source).toBe('copy')
    expect(reads.sent[0].envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'board', 'card'])
    expect(useCaptureStore.getState().lastRecord).toBe(reads.sent[0])
    expect(useCaptureStore.getState().floating).toBe(floating)
    expect(h.contextCopy).toHaveBeenCalledTimes(1)
    expect(h.contextCopy).toHaveBeenCalledWith(reads.sent[0].envelope)
    const notice = useTransientNoticeStore.getState().notice
    expect(notice?.state).toBe('success')
    expect(notice?.text).toBe('Context copied · card Wire PTT turn boundary')
  })

  it('with the pinned readout focused writes nothing and shows the warning notice (AC4)', async () => {
    h.reads = makeReads(readout)
    await copyContextReference()
    expect(h.contextCopy).not.toHaveBeenCalled()
    const reads = h.reads as ReturnType<typeof makeReads>
    expect(reads.sent[0].readoutFocused).toBe(true)
    expect(useTransientNoticeStore.getState().notice?.state).toBe('warning')
    expect(useTransientNoticeStore.getState().notice?.text).toBe('Nothing copied. The debug readout is focused.')
  })

  it('copies an artifact by its resource ID and title through both clipboard formats', async () => {
    h.reads = makeReads(artifact)
    await copyContextReference()
    const envelope = (h.reads as ReturnType<typeof makeReads>).sent[0].envelope
    expect(h.contextCopy).toHaveBeenCalledWith(envelope)
    expect(envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'artifact'])
    const token = buildContextToken(envelope)
    expect(token).toBe('@context[artifact:art_10 "Quarterly results"]')
    expect(parseContextToken(token)).toMatchObject({ kind: 'artifact', id: 'art_10', label: 'Quarterly results' })
    expect(readContextPayloadsFromHtml(buildContextHtml(envelope))).toStrictEqual([envelope])
    expect(useTransientNoticeStore.getState().notice?.text).toBe('Context copied · artifact Quarterly results')
  })

  it('copies workspace context for a panel without a registry entry', async () => {
    h.reads = makeReads({ ...artifact, type: 'editor' })
    await copyContextReference()
    const [record] = (h.reads as ReturnType<typeof makeReads>).sent
    expect(record.readoutFocused).toBe(false)
    expect(record.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace'])
    expect(h.contextCopy).toHaveBeenCalledWith(record.envelope)
  })

  it('a failed or throwing write shows the error notice (REQ-034 AC5)', async () => {
    h.reads = makeReads(board)
    h.contextCopy.mockResolvedValueOnce({ ok: false, error: 'boom' } as never)
    await copyContextReference()
    expect(useTransientNoticeStore.getState().notice?.state).toBe('error')
    h.contextCopy.mockRejectedValueOnce(new Error('ipc gone'))
    await copyContextReference()
    expect(useTransientNoticeStore.getState().notice?.state).toBe('error')
    expect(useTransientNoticeStore.getState().notice?.text).toBe("Couldn't copy context")
  })
})

describe('showContextReadout with a pinned readout on screen (Matt, 2026-09-22)', () => {
  it('captures but raises no floating readout over a mounted pinned one, and opens again once that panel is gone', async () => {
    h.reads = makeReads(board)
    const unregister = registerPinnedReadout('p-9')
    await showContextReadout()
    const reads = h.reads as ReturnType<typeof makeReads>
    // The capture still ran: the pinned panel updates from the held record.
    expect(reads.sent).toHaveLength(1)
    expect(useCaptureStore.getState().lastRecord).toBe(reads.sent[0])
    expect(useCaptureStore.getState().floating).toBeNull()

    // A floating readout that is already open keeps updating, so the key never
    // leaves a stale one on screen.
    useCaptureStore.setState({ floating: reads.sent[0] })
    await showContextReadout()
    expect(useCaptureStore.getState().floating).toBe(reads.sent[1])

    // The pinned panel closes (unmounts): the key opens the floating readout again.
    useCaptureStore.setState({ floating: null })
    unregister()
    await showContextReadout()
    expect(useCaptureStore.getState().floating).toBe(reads.sent[2])
  })
})
