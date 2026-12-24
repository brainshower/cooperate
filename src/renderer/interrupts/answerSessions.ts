import { create } from 'zustand'
import { canvasCameraMoveEpoch, getAllCanvasStores } from '../stores/canvasStore'
import type { Interrupt } from '../../shared/types'
import { partCount, questionsFor, sendFailure, type AnswerDraft } from '../questionSlideout/answers'
import { t } from '../../shared/i18n'

export interface AnswerSession {
  record: Interrupt
  host: string
  questionStart?: number
  draft?: AnswerDraft
  /** Bumped when the draft is set from outside the form, which then starts from it. */
  draftRevision?: number
  error?: string
  /** Each presentation may focus once, unless later input or camera motion cancels it. */
  focusPending: boolean
  cameraUnchanged: () => boolean
  focusRequest: number
}

export interface ReviewDraft {
  itemId?: string
  opened: string[]
  dropped: string[]
  edits: Record<string, Record<string, unknown>>
  list: boolean
}

export const reviewDrafts = new Map<string, ReviewDraft>()

/** An answer waiting to be filled once its question is presented. */
const waitingAnswers = new Map<string, string>()

/** Window-local presentation only; main remains the authority for pending/resolved state. */
export const useAnswerSessions = create<{ sessions: AnswerSession[] }>(() => ({ sessions: [] }))

export function presentAnswer(record: Interrupt, host: string, explicit = false): void {
  useAnswerSessions.setState(({ sessions }) => {
    const existing = sessions.find(session => session.record.id === record.id)
    if (record.mergedInto) return { sessions }
    if (existing && !explicit) return { sessions: sessions.map(session => session === existing ? { ...session, record, host } : session) }
    const next = sessions.filter(session => session.record.id !== record.id)
    const waiting = waitingAnswers.get(record.id)
    waitingAnswers.delete(record.id)
    const cameras = getAllCanvasStores().map(store => ({ store, epoch: canvasCameraMoveEpoch(store),
      offset: store.getState().viewportOffset, zoom: store.getState().zoomLevel }))
    const cameraUnchanged = () => cameras.every(({ store, epoch, offset, zoom }) =>
      canvasCameraMoveEpoch(store) === epoch && store.getState().zoomLevel === zoom
      && store.getState().viewportOffset.x === offset.x && store.getState().viewportOffset.y === offset.y)
    const questionStart = existing?.questionStart ?? Math.max(0, ...sessions.filter(s => s.host === host).map(s => (s.questionStart ?? 0) + partCount(questionsFor(s.record))))
    next.push({ ...existing, record, host, questionStart, focusPending: true, cameraUnchanged, focusRequest: (existing?.focusRequest ?? 0) + 1, ...(waiting !== undefined ? filled(record, waiting, existing?.draftRevision) : {}) })
    return { sessions: next.sort((a, b) => a.record.createdAt - b.record.createdAt || ((sessions.findIndex(s => s.record.id === a.record.id) + sessions.length + 1) % (sessions.length + 1) - (sessions.findIndex(s => s.record.id === b.record.id) + sessions.length + 1) % (sessions.length + 1))) }
  })
}

/** Input elsewhere supersedes any pending presentation, even before its host mounts. */
export function cancelAnswerFocus(target: EventTarget | null): void {
  const { sessions } = useAnswerSessions.getState()
  const insideId = typeof Element !== 'undefined' && target instanceof Element ? target.closest('[data-question-group]')?.getAttribute('data-question-group') : undefined
  const shouldCancel = (session: AnswerSession) => session.focusPending && session.record.id !== insideId
  if (!sessions.some(shouldCancel)) return
  useAnswerSessions.setState({ sessions: sessions.map(session =>
    shouldCancel(session) ? { ...session, focusPending: false } : session) })
}

function filled(record: Interrupt, text: string, revision = 0): Pick<AnswerSession, 'draft' | 'draftRevision'> {
  const questions = 'questions' in record.payload ? record.payload.questions : []
  return { draft: { selected: questions.map(() => []), texts: questions.map((_, index) => index === 0 ? text : ''), modelTouched: false }, draftRevision: revision + 1 }
}

/** Put words in a question's free-text answer without submitting it (Voice
 *  Interface REQ-025 c4, send immediately off). */
export function fillAnswer(id: string, text: string): void {
  const session = useAnswerSessions.getState().sessions.find(candidate => candidate.record.id === id)
  if (!session) { waitingAnswers.set(id, text); return }
  updateAnswer(id, filled(session.record, text, session.draftRevision))
}

const draftWrites = new Map<string, number>()
/** Older main-process echoes must not replace keystrokes still being shared. */
export function applySharedDraft(id: string, draft: AnswerDraft): void {
  if (draftWrites.has(id)) return
  useAnswerSessions.setState(({ sessions }) => ({ sessions: sessions.map(s => s.record.id === id && JSON.stringify(s.draft) !== JSON.stringify(draft) ? { ...s, draft } : s) }))
}

export function updateAnswer(id: string, patch: Partial<Pick<AnswerSession, 'draft' | 'error'>>): void {
  if (patch.draft && typeof window !== 'undefined' && window.electronAPI?.interruptDraft) {
    draftWrites.set(id, (draftWrites.get(id) ?? 0) + 1)
    void window.electronAPI.interruptDraft({ id, draft: patch.draft }).catch(error => { updateAnswer(id, { error: t('context:interrupts.draftShareFailed', { reason: sendFailure(error) }) }) }).finally(() => {
      const remaining = (draftWrites.get(id) ?? 1) - 1
      if (remaining) draftWrites.set(id, remaining)
      else draftWrites.delete(id)
    })
  }
  useAnswerSessions.setState(({ sessions }) => ({ sessions: sessions.map(session => session.record.id === id ? { ...session, ...patch } : session) }))
}

/** Removing a stopped group is local; pending questions cannot be hidden. */
export function closeStoppedAnswer(id: string): void {
  useAnswerSessions.setState(({ sessions }) => ({ sessions: sessions.filter(session => session.record.id !== id || session.record.state === 'pending') }))
}

export function hasDraft(draft?: AnswerDraft): boolean {
  return !!draft && (draft.selected.some(values => values.length > 0) || draft.texts.some(text => text.length > 0))
}

export function reconcileAnswers(records: Interrupt[], resolvedIds: string[]): void {
  for (const id of resolvedIds) reviewDrafts.delete(id)
  useAnswerSessions.setState(({ sessions }) => ({ sessions: sessions.flatMap(session => {
    const record = records.find(record => record.id === session.record.id)
    if (!record) return resolvedIds.includes(session.record.id) ? [] : [session]
    if (record.mergedInto) return []
    if (record.state === 'pending') return [{ ...session, record }]
    const stopped = record.resolution === 'timeout' || record.cancelledBy === 'stop' || record.cancelledBy === 'asker-exit'
    return stopped && hasDraft(session.draft) ? [{ ...session, record }] : []
  }) }))
}
