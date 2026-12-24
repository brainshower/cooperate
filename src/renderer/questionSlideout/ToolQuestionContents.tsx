import { useState, type CSSProperties } from 'react'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { toolQuestionAnswer } from '../../shared/externalTools/questionAnswer'
import type { ToolQuestion } from '../../shared/externalTools/types'
import { useT } from '../i18n'
import { updateAnswer, type AnswerSession } from '../interrupts/answerSessions'
import { QuestionView } from './QuestionView'
import { sendFailure } from './answers'

export function ToolQuestionContents({ session, question }: { session: AnswerSession; question: ToolQuestion }) {
  const t = useT()
  const { record } = session
  const [sending, setSending] = useState(false)
  const draft = session.draft ?? { selected: question.questions.map(() => []), texts: question.questions.map(() => ''), modelTouched: false }
  const reply = { choices: draft.selected, notes: draft.texts }
  const canSend = !!toolQuestionAnswer(question.questions, reply)

  async function respond(resolution: 'accept' | 'decline') {
    if (sending || (resolution === 'accept' && !canSend)) return
    setSending(true)
    updateAnswer(record.id, { error: undefined })
    try {
      await window.electronAPI.interruptRespond({ id: record.id, resolution, ...(resolution === 'accept' ? { answer: reply } : {}) })
    } catch (error) {
      updateAnswer(record.id, { error: sendFailure(error) })
      setSending(false)
    }
  }

  return <div className="tool-review tool-question" data-tool-question={record.id} data-question-group={record.id}
    style={{ '--review-accent': record.actor.color } as CSSProperties} onKeyDown={event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        event.stopPropagation()
        void respond('accept')
      }
    }}>
    <header className="review-header" data-slideout-header>
      <ExternalToolMark {...question} />
      <span>{t('externalTools:question.asking', { service: question.service })}</span>
    </header>
    <div className="review-body" data-slideout-body>
      <p className="tool-question-context">{t('externalTools:question.context', {
        action: question.actionTitle ?? question.action.replace(/[_-]/g, ' '), agent: record.actor.displayName, service: question.service,
      })}</p>
      {question.message && <p className="tool-question-message">{question.message}</p>}
      {question.questions.map((field, index) => <QuestionView key={field.key} question={field} toolField={field}
        text={draft.texts[index] ?? ''} selected={draft.selected[index] ?? []} open onOpen={() => {}} onClose={() => {}}
        workerDetails={field.description} onChange={(selected, text) => updateAnswer(record.id, { draft: {
          ...draft, selected: draft.selected.map((value, i) => i === index ? selected : value),
          texts: draft.texts.map((value, i) => i === index ? text : value),
        } })} />)}
      {session.error && <p className="review-error review-limit" role="alert">{session.error}</p>}
    </div>
    <footer className="review-footer" data-slideout-footer>
      <span className="review-shortcut">{t('context:questions.footer.hint')}</span>
      <button type="button" className="review-secondary" disabled={sending} onClick={() => void respond('decline')}>{t('externalTools:question.decline')}</button>
      <button type="button" className="contrast-fill review-primary" disabled={sending || !canSend} onClick={() => void respond('accept')}>{t('externalTools:question.send')}</button>
    </footer>
  </div>
}
