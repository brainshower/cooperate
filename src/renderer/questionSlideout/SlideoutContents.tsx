import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { Interrupt, Actor, TeamNode } from '../../shared/types'
import { useCodingStore } from '../../agent/renderer/codingStore'
import { AskReason } from '../../agent/renderer/quickChat/AskReason'
import { closeStoppedAnswer, updateAnswer, type AnswerSession } from '../interrupts/answerSessions'
import { presentationHost } from '../interrupts/interruptSurface'
import { actorChain } from '../../shared/ownerPresentation'
import { useTeamStore } from '../stores/teamStore'
import { Tooltip } from '../ui/Tooltip'
import { ToolQuestionContents } from './ToolQuestionContents'
import { QuestionView } from './QuestionView'
import { ServerQuestion, type ServerPart } from './ServerQuestion'
import { answeredParts, isAnswered, answerSummary, answerValue, choiceLabel, headerText, initialAnswer, partCount, questionsFor, sendFailure, stoppedReason } from './answers'
import { useT } from '../i18n'

/** Glyphs, not text. */
const CLOSE_GLYPH = '✕'
const MORE_GLYPH = '⋯'

const secondary: CSSProperties = { height: 26, padding: '0 12px', borderRadius: 7, border: '1px solid var(--border-strong)', fontSize: 11.5, color: 'var(--text-secondary)' }
function GeneralSlideoutContents({ sessions, report, about, onAbout, onAsker, canOpenAsker, onPatch = updateAnswer, onResponse, onSkip }: {
  /** A quick chat's report around the form; `reason` is a couldn't-do-it ask's reason, drawn before the form. */
  report?: {steps:React.ReactNode; continueButton:React.ReactNode; reason?:string}
  onPatch?: typeof updateAnswer; onResponse?: (response: { id: string; resolution: 'accept' | 'decline' | 'cancel'; answer?: Interrupt['answer'] }) => void | Promise<void>; onSkip?: (id: string) => void | Promise<void>
  sessions: AnswerSession[]; form: 'outside' | 'overlay'; about?: string; onAbout?(): void; onAsker?(record: Interrupt): void; canOpenAsker?(record: Interrupt): boolean
}) {
  const t = useT()
  const [openQuestion, setOpenQuestion] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState<'cancel' | 'decline'>()
  const [now, setNow] = useState(Date.now)
  const [sending, setSending] = useState(false)
  const teams = useTeamStore(state => state.workspaces)
  const allActors: Actor[] = []
  const visit = (nodes: TeamNode[]) => { for (const node of nodes) { allActors.push(node.actor); visit(node.children) } }
  visit(teams[sessions[0]?.record.workspaceId]?.roots ?? [])
  const actor = (r: Interrupt) => allActors.find(a => a.id === r.actor.id) ?? r.actor
  const codingPanels = useCodingStore(state => state.panels)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const waiting = sessions.filter(s => s.record.state === 'pending')
  const actors = [...new Map(waiting.flatMap(s => [s.record.actor, ...(s.record.mergedActors ?? [])]).map(a => [a.id, a])).values()]
  const count = waiting.reduce((n, s) => n + partCount(questionsFor(s.record)), 0)
  const answerable = waiting.filter(s => s.record.affordances.accept).flatMap(s => { const d = s.draft ?? initialAnswer(s.record); return questionsFor(s.record).map((q, i) => ({ q, selected: d.selected[i] ?? [], text: d.texts[i] ?? '' })) })
  const answered = answerable.reduce((n, a) => n + answeredParts(a.q, a.selected, a.text), 0)
  // A server question with only some of its parts picked has nothing to send yet.
  const sendable = report && answerable.length === 1 && answerable[0].q.choices?.length
    ? answerable[0].selected.length > 0 : answerable.some(a => isAnswered(a.q, a.selected, a.text))
  const solo = waiting.length === 1 ? waiting[0].record : undefined
  const reportScroll = useRef<HTMLDivElement>(null)
  const reportQuestion = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = reportScroll.current
    if (scroll && reportQuestion.current) {
      scroll.scrollTop += reportQuestion.current.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    }
  }, [solo?.id])
  const extension = useCallback((record: Interrupt) => record.source === 'extension-dialog'
    ? Object.values(codingPanels).flatMap(panel => panel.uiRequests).find(r => r.id === record.dialogId) : undefined, [codingPanels])
  useEffect(() => {
    for (const session of sessions) {
      const request = extension(session.record)
      if (!session.draft && request?.prefill) onPatch(session.record.id, { draft: { ...initialAnswer(session.record), texts: [String(request.prefill)] } })
    }
  }, [sessions, extension, onPatch])
  const ext = solo && extension(solo)
  const simple = !!solo && (['acquire', 'join-request', 'claim-return-request'].includes(solo.reason) || ext?.method === 'confirm')
  const applied = solo?.joinApproval?.applied === true
  const primaryAction = !waiting.length ? 'close' : solo?.reason === 'acquire' ? 'done' : solo?.reason === 'join-request' ? applied ? 'finishApproval' : 'accept'
    : solo?.reason === 'claim-return-request' ? 'initialClaim' in solo.payload && solo.payload.initialClaim ? 'grantOwnership' : 'giveBack' : ext?.method === 'confirm' ? 'yes' : 'send'
  const canLeave = (session: AnswerSession, resolution: 'cancel' | 'decline') => !!session.record.affordances[resolution] && !session.record.joinApproval?.applied
  const respond = async (session: AnswerSession, resolution: 'accept' | 'decline' | 'cancel', answer?: Interrupt['answer']) => {
    onPatch(session.record.id, { error: undefined })
    try {
      if (resolution === 'cancel') { if (onSkip) await onSkip(session.record.id); else await window.electronAPI.interruptClear({ id: session.record.id }) }
      else await (onResponse ?? window.electronAPI.interruptRespond)({ id: session.record.id, resolution, ...(answer ? { answer } : {}) })
    } catch (error) { onPatch(session.record.id, { error: sendFailure(error) }) }
  }
  const send = async () => {
    if (sending) return
    if (!waiting.length) { sessions.forEach(s => closeStoppedAnswer(s.record.id)); return }
    if (!simple && !sendable) return
    setSending(true)
    try {
      await Promise.all(waiting.map(s => {
        const draft = s.draft ?? initialAnswer(s.record)
        return !s.record.affordances.accept ? undefined : simple ? respond(s, 'accept', ext?.method === 'confirm' ? { text: 'true' } : undefined) : questionsFor(s.record).some((q, i) => isAnswered(q, draft.selected[i] ?? [], draft.texts[i] ?? '')) ? respond(s, 'accept', answerValue(s.record, draft)) : undefined
      }))
    } finally { setSending(false) }
  }
  const leave = (resolution: 'cancel' | 'decline') => {
    setMenu(false)
    if (waiting.some(s => s.draft && (s.draft.texts.some(Boolean) || s.draft.selected.some((v, i) => v.length && (!questionsFor(s.record)[i]?.modelPicker || s.draft?.modelTouched))))) { setConfirm(resolution); return }
    void Promise.all(waiting.filter(s => canLeave(s, resolution)).map(s => respond(s, resolution)))
  }
  const showMenu = waiting.length > 0 && !applied && solo?.reason !== 'acquire' && solo?.reason !== 'claim-return-request'
  let offset = 0
  const total = Math.max(sessions.reduce((n, s) => n + partCount(questionsFor(s.record)), 0), ...sessions.map(s => (s.questionStart ?? 0) + partCount(questionsFor(s.record))))
  return <div className="flex h-full flex-col text-primary" style={{ minHeight: 140 }} onKeyDown={event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send() }
    if (event.key === 'Escape') { event.stopPropagation(); setMenu(false); setConfirm(undefined) }
  }}>
    <div ref={report ? reportScroll : undefined} className={report ? 'min-h-0 flex-1 overflow-y-auto px-[18px] pt-4' : 'contents'}>
    {report && <div>{report.steps}
      {report.reason && <AskReason text={report.reason}/>}
      <div ref={reportQuestion} className="mt-3 flex items-center justify-between text-[13px] font-medium">
        {t('chat:selection.asking')}
        <span className="text-[11px] text-muted">{t('context:questions.header.progress', { answered, total: count })}</span>
      </div>
    </div>}
    {!report && <div data-slideout-header style={{ height: 35, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 8px 0 14px', gap: 8, borderBottom: '1px solid var(--border-subtle)', background: 'var(--titlebar-bg)', fontSize: 12, fontWeight: 600 }}>
      <span className="flex">{(actors.length ? actors : sessions.slice(0, 1).map(s => s.record.actor)).map((a, i) => <span key={a.id} style={{ width: 9, height: 9, borderRadius: '50%', background: a.color, marginLeft: i ? -5 : 0, boxShadow: '0 0 0 2px var(--surface-1)' }} />)}</span>
      <span>{actors.length ? headerText(actors.map(a => a.displayName)) : t('context:questions.header.stoppedWaiting', { name: sessions[0]?.record.actor.displayName })}</span>
      {count > 0 && !simple && <span style={{ marginLeft: 'auto', fontSize: 10.5, fontWeight: 400, color: 'var(--text-muted)' }}>{t('context:questions.header.progress', { answered, total: count })}</span>}
    </div>}
    {about && <button type="button" data-testid="question-resource" onClick={onAbout} className="text-left" style={{ height: 26, padding: '0 14px', fontSize: 10.5, color: 'rgb(var(--agent-rgb))', borderBottom: '1px solid var(--border-subtle)' }}>{t('context:questions.about', { name: about })}</button>}
    {waiting.filter(s => s.record.timeoutMs !== undefined).map(({ record }) => { const seconds = Math.max(0, Math.ceil((record.createdAt + record.timeoutMs! - now) / 1000)); return <div key={record.id} data-time-limit style={{ height: 26, flexShrink: 0, padding: '0 14px', fontSize: 10.5, lineHeight: '26px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--text-muted)', borderBottom: '1px solid var(--border-subtle)' }}>{t('context:questions.timeLimit', { name: record.actor.displayName, time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` })}</div> })}
    <div data-slideout-body className="flex-1 overflow-y-auto" style={{ padding: '4px 0', minHeight: 0 }}>
      {sessions.map((session, groupIndex) => {
        const { record } = session, draft = session.draft ?? initialAnswer(record), request = extension(record)
        const questions = questionsFor(record), start = session.questionStart ?? offset; offset += partCount(questions)
        const stopped = record.state !== 'pending'
        const own = session.host === presentationHost(record.workspaceId, record.askerPanelId) || session.host.endsWith(':sidebar-chat')
        let line: string | undefined
        if (record.reason === 'acquire' && 'site' in record.payload) line = t('context:questions.line.login', { name: record.actor.displayName, site: record.payload.site })
        if (record.reason === 'join-request') line = 'boardName' in record.payload ? t('context:questions.line.joinBoard', { name: record.actor.displayName, board: record.payload.boardName }) : 'mapName' in record.payload ? t('context:questions.line.joinMap', { name: record.actor.displayName, map: record.payload.mapName }) : t('context:questions.line.joinResource', { name: record.actor.displayName })
        if (record.reason === 'claim-return-request') line = 'initialClaim' in record.payload && record.payload.initialClaim ? t('context:questions.line.claimTerminal', { name: record.actor.displayName }) : t('context:questions.line.claimPanel', { name: record.actor.displayName })
        if (request) line = String(request.title ?? '')
        return <div key={record.id} data-question-group={record.id} style={groupIndex ? { borderTop: '1px solid var(--border-strong)', marginTop: 2 } : undefined}>
          {!report && !own && !stopped && <div data-asker-line style={{ padding: '9px 14px 2px', display: 'flex', alignItems: 'center', gap: 7, fontSize: 11, color: 'var(--text-secondary)' }}>
            <span data-asker-dot style={{ width: 8, height: 8, flexShrink: 0, borderRadius: '50%', background: actor(record).color }} /><Tooltip label={actorChain(actor(record) as Actor, allActors)}><span className="font-semibold" style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{record.actor.displayName}</span></Tooltip>
            <span className="text-muted" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{t('context:questions.asker.asked', { minutes: Math.max(0, Math.floor((now - record.createdAt) / 60000)) })}</span>
            {onAsker && (!canOpenAsker || canOpenAsker(record)) && <button type="button" style={{ marginLeft: 'auto', flexShrink: 0, whiteSpace: 'nowrap', color: 'rgb(var(--agent-rgb))' }} onClick={() => onAsker(record)}>{record.source === 'cate-ask' ? t('context:questions.asker.openTerminal') : t('context:questions.asker.openChat')}</button>}
          </div>}
          {stopped ? <div style={{ padding: '16px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="flex text-[12px] font-semibold">{stoppedReason(record) ? waiting.length ? t('context:questions.stopped.partial', { name: record.actor.displayName }) : t('context:questions.stopped.all', { name: record.actor.displayName }) : `${record.actor.displayName} · ${record.state}`}{waiting.length > 0 && <button aria-label={t('context:questions.stopped.remove', { name: record.actor.displayName })} className="ml-auto text-agent" style={{ fontSize: 11 }} onClick={() => closeStoppedAnswer(record.id)}>{CLOSE_GLYPH}</button>}</div>
            <p className="text-[11px] leading-[1.5] text-muted">{stoppedReason(record) ?? record.narrative}</p>
            <div className="mt-[6px] flex text-[10px] font-[650] tracking-[.07em] text-muted">{waiting.length ? t('context:questions.stopped.theirAnswers', { name: record.actor.displayName.toUpperCase() }) : t('context:questions.stopped.yourAnswers')}<button className="ml-auto rounded-md border border-strong px-2 py-[2px] text-[11px] text-secondary" onClick={() => { void navigator.clipboard.writeText(answerSummary(record, draft)) }}>{t('context:questions.stopped.copy')}</button></div>
            <div className="whitespace-pre-wrap select-text rounded-[7px] border border-subtle bg-surface-0 px-[9px] py-2 text-[11.5px] leading-[1.5] text-secondary">{answerSummary(record, draft) || record.answer?.text || record.answer?.choices?.flatMap((values, index) => values.map(value => choiceLabel(questions[index], value))).join(' · ')}</div>
          </div> : <>
            {line && <p style={{ padding: '12px 14px 4px', fontSize: request ? 12.5 : 13, fontWeight: request ? 600 : 400, lineHeight: 1.45 }}>{line}</p>}
            {request?.message && <p style={{ padding: '0 14px', fontSize: 12, lineHeight: 1.5, color: 'var(--text-secondary)' }}>{String(request.message)}</p>}
            {!report?.reason && record.narrative && <p data-agent-note style={{ padding: line ? '0 14px' : '10px 14px 0', fontSize: 12, lineHeight: 1.5, color: 'var(--text-secondary)' }}>{record.narrative}</p>}
            {record.joinApproval?.applied && <p role="status" className="mx-[14px] mt-[10px] rounded-md bg-surface-3 p-2 text-[11.5px] leading-[1.45]">{t('context:questions.applied')}</p>}
            {waiting.length > 1 && (['acquire', 'join-request', 'claim-return-request'].includes(record.reason) || request?.method === 'confirm') && <div className="flex justify-end gap-2 px-[14px] py-3">
              <button style={secondary} disabled={!record.affordances.decline || record.joinApproval?.applied} onClick={() => { void respond(session, request?.method === 'confirm' ? 'accept' : 'decline', request?.method === 'confirm' ? { text: 'false' } : undefined) }}>{request?.method === 'confirm' ? t('context:questions.group.no') : t('context:questions.group.decline')}</button>
              <button className="contrast-fill question-primary" disabled={!record.affordances.accept} onClick={() => { void respond(session, 'accept', request?.method === 'confirm' ? { text: 'true' } : undefined) }}>{record.reason === 'acquire' ? t('context:questions.group.done') : record.reason === 'join-request' ? record.joinApproval?.applied ? t('context:questions.group.finishApproval') : t('context:questions.group.accept') : request?.method === 'confirm' ? t('context:questions.group.yes') : 'initialClaim' in record.payload && record.payload.initialClaim ? t('context:questions.group.grantOwnership') : t('context:questions.group.giveBack')}</button>
            </div>}
            {!['acquire', 'join-request', 'claim-return-request'].includes(record.reason) && request?.method !== 'confirm' && questions.map((question, i) => {
              const key = `${record.id}:${i}`, selected = draft.selected[i] ?? [], text = draft.texts[i] ?? ''
              const number = total > 1 ? start + partCount(questions.slice(0, i)) + 1 : undefined
              const change = (values: string[], value: string) => onPatch(record.id, { draft: { ...draft, modelTouched: draft.modelTouched || !!question.modelPicker,
                selected: questions.map((_, j) => j === i ? values : draft.selected[j] ?? []), texts: questions.map((_, j) => j === i ? value : draft.texts[j] ?? '') } })
              if (question.serverSource) return <ServerQuestion key={key} workspaceId={record.workspaceId} text={question.text} source={question.serverSource} number={number} selected={selected}
                open={openQuestion?.startsWith(key + ':') ? openQuestion.slice(key.length + 1) as ServerPart : null} onOpen={part => setOpenQuestion(part && `${key}:${part}`)} onChange={values => change(values, '')} />
              const workerLines = record.reason === 'authorize' && /\n\d+\. /.test(question.text) ? question.text.split('\n') : undefined
              return <QuestionView key={key} question={workerLines ? {...question,text:workerLines[0]} : question} workerDetails={workerLines?.slice(1).join('\n')} number={number} selected={selected} text={text}
                placeholder={request?.placeholder ? String(request.placeholder) : undefined} existingFiles={() => window.electronAPI.interruptSuggestedFiles(record.id, i)} open={openQuestion === key || (!!question.modelPicker && !draft.modelTouched) || (!selected.length && !text.length)}
                onOpen={() => setOpenQuestion(key)} onClose={() => setOpenQuestion(null)} onChange={change} />
            })}
          </>}
        </div>
      })}
    </div>
    </div>
    {waiting.filter(s => s.error).map(s => <p key={s.record.id} role="alert" style={{ margin: '0 14px 10px', padding: 8, borderRadius: 6, fontSize: 11, lineHeight: 1.45, background: 'var(--surface-3)', color: 'var(--activity-orange)' }}>{t('context:questions.sendFailed', { error: s.error })}</p>)}
    {confirm && <div style={{ margin: '0 14px 10px', padding: 9, borderRadius: 7, fontSize: 11, background: 'var(--surface-3)' }}>{confirm === 'cancel' ? t('context:questions.confirm.skip') : t('context:questions.confirm.decline')}
      <div className="flex justify-end gap-2 mt-2"><button style={{ height: 22, padding: '0 8px', fontSize: 11, color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)', borderRadius: 5 }} onClick={() => setConfirm(undefined)}>{t('context:questions.confirm.keep')}</button><button className="contrast-fill question-discard" style={{ borderRadius: 5, height: 22, padding: '0 8px' }} onClick={() => { void Promise.all(waiting.filter(s => canLeave(s, confirm)).map(s => respond(s, confirm))); setConfirm(undefined) }}>{t('context:questions.confirm.discard')}</button></div>
    </div>}
    <div data-slideout-footer style={{ position: 'relative', height: 46, flexShrink: 0, padding: '0 10px 0 14px', gap: 8, borderTop: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', background: 'var(--surface-1)' }}>
      {report?.continueButton ?? <span style={{ marginRight: 'auto', fontSize: 10.5, color: 'var(--text-muted)' }}>{primaryAction === 'send' ? t('context:questions.footer.hint') : ''}</span>}
      {showMenu && <Tooltip label={t('context:questions.footer.more')}><button aria-label={t('context:questions.footer.more')} type="button" style={{ width: 22, height: 22, borderRadius: 6, color: 'var(--text-secondary)' }} onClick={() => setMenu(!menu)}>{MORE_GLYPH}</button></Tooltip>}
      {menu && <div role="menu" data-browser-occluder style={{ position: 'absolute', right: 58, bottom: 44, width: 230, padding: 5, borderRadius: 9, border: '1px solid var(--border-strong)', background: 'var(--surface-2)', boxShadow: '0 12px 28px var(--shadow-node)' }}>
        <button disabled={!waiting.some(s => canLeave(s, 'cancel'))} role="menuitem" className="w-full text-left hover:bg-surface-3 rounded-md px-[9px] py-[7px] text-[11.5px]" onClick={() => leave('cancel')}>{t('context:questions.menu.skip')}</button>
        <p className="mt-[2px] px-[9px] text-[10.5px] leading-[1.4] text-muted">{t('context:questions.menu.skipNote', { names: actors.map(a => a.displayName).join(' and ') })}</p>
        {solo?.reason !== 'join-request' && <><button disabled={!waiting.some(s => canLeave(s, 'decline'))} role="menuitem" className="w-full text-left hover:bg-surface-3 rounded-md px-[9px] py-[7px] text-[11.5px]" onClick={() => leave('decline')}>{t('context:questions.menu.decline')}</button><p className="mt-[2px] px-[9px] text-[10.5px] leading-[1.4] text-muted">{t('context:questions.menu.declineNote', { names: actors.map(a => a.displayName).join(' and ') })}</p></>}
      </div>}
      {simple && <button type="button" data-testid="question-decline" disabled={applied || (ext?.method === 'confirm' ? !solo?.affordances.accept : !solo?.affordances.decline)} className="disabled:opacity-40" style={secondary} onClick={() => ext?.method === 'confirm' ? void respond(waiting[0], 'accept', { text: 'false' }) : leave('decline')}>{ext?.method === 'confirm' ? t('context:questions.footer.no') : t('context:questions.footer.decline')}</button>}
      <button type="button" data-testid="question-primary-action" className="contrast-fill question-primary disabled:opacity-40" disabled={sending || (waiting.length > 0 && (simple ? !solo?.affordances.accept : !sendable))} onClick={() => { void send() }}>{t(`context:questions.primary.${primaryAction}`)}</button>
    </div>
  </div>
}


export function SlideoutContents(props: Parameters<typeof GeneralSlideoutContents>[0]) {
  const session = props.sessions[0]
  const payload = session?.record.payload
  if (payload && 'toolQuestion' in payload) return <ToolQuestionContents session={session} question={payload.toolQuestion} />
  return <GeneralSlideoutContents {...props} />
}
