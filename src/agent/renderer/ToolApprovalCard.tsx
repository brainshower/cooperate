import { useState } from 'react'
import type { Interrupt } from '../../shared/types'
import { useT } from '../../renderer/i18n'
import { answerSurface } from '../../renderer/interrupts/interruptSurface'
import { presentAnswer, useAnswerSessions } from '../../renderer/interrupts/answerSessions'
import { ExternalToolMark } from '../../renderer/ui/ExternalToolMark'
import { useJoinedServer } from '../../renderer/lib/joinedServer'
import './externalToolActivity.css'

export function ToolApprovalCard({ record }: { record: Interrupt }) {
  const t = useT()
  const open = useAnswerSessions(state => state.sessions.some(session => session.record.id === record.id))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // On a joined screen the server answers the run and reads its own journal (REQ-064 AC7).
  const server = useJoinedServer(record.workspaceId)
  if (!('toolApproval' in record.payload)) return null
  const approval = record.payload.toolApproval
  if (approval.callerKind === 'terminal') return null
  const journal = approval.variant === 'journal'
  const gmail = (approval.toolId === 'gmail' || approval.galleryId === 'gmail') && /\bsend\b/i.test(approval.action.replace(/_/g, ' '))
  const actionName = approval.action.replace(/[_-]/g, ' ')
  const [verb, ...words] = actionName.split(/\s+/)
  const action = words.length ? t('externalTools:chat.questionAction', { verb: verb.charAt(0).toUpperCase() + verb.slice(1), thing: words.join(' ') }) : actionName

  const count = approval.items.length
  const recipients = new Set(approval.items.flatMap(item => {
    const to = item.args.to ?? item.args.recipient ?? item.args.recipients
    return (Array.isArray(to) ? to : [to]).filter((value): value is string => typeof value === 'string')
  }))
  const first = approval.items[0]
  const subject = first.args.subject
  const sharedSubject = typeof subject === 'string' && approval.items.every(item => item.args.subject === subject)
    ? subject : first.summary
  const summary = count > 1 && recipients.size
    ? t('externalTools:chat.batchSummary', { recipients: t('externalTools:chat.batchRecipients', { count: recipients.size }),
        summary: sharedSubject || actionName })
    : first.summary

  async function answer(allow: boolean) {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await window.electronAPI.interruptRespond({ id: record.id, resolution: allow ? 'accept' : 'decline',
        ...(allow ? { answer: { toolApproval: { choice: 'allow-once', ...(count > 1 ? { items: approval.items.map(item => ({ id: item.id })) } : {}) } } } : {}) })
    } catch {
      setBusy(false)
      setFailed(true)
    }
  }

  return <div className="tool-approval-card" data-tool-approval={record.id}>
    <h3><ExternalToolMark {...approval} />
      {t(journal ? 'externalTools:journal.question' : count > 1
        ? gmail ? 'externalTools:chat.gmailBatchQuestion' : 'externalTools:chat.batchQuestion'
        : gmail ? 'externalTools:chat.gmailQuestion' : 'externalTools:chat.question', {
        service: approval.service, action: count > 1 ? actionName : action, count,
      })}
    </h3>
    {journal ? <p>{server ? t('externalTools:journal.summaryServer', { server }) : t('externalTools:journal.summary')}</p> : summary && <p>{summary}</p>}
    <div className="tool-approval-buttons">
      <button className="tool-approval-review" type="button" aria-pressed={open} onClick={() => presentAnswer(record, answerSurface(record).host, true)}>{t('externalTools:chat.review')}</button>
      <button className="contrast-fill [--contrast-fill:var(--focus-blue)]" type="button" disabled={busy} onClick={() => void answer(true)}>{t('externalTools:chat.once')}</button>
      <button type="button" disabled={busy} onClick={() => void answer(false)}>{t(journal ? 'externalTools:journal.deny' : 'externalTools:chat.deny')}</button>
    </div>
    {failed && <p role="alert">{t('externalTools:review.saveError')}</p>}
  </div>
}
