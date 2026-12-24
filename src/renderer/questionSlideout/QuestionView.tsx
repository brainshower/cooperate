import { useLayoutEffect, useRef, useState } from 'react'
import type { ToolQuestionField } from '../../shared/externalTools/types'
import type { InterruptQuestion } from '../../shared/types'
import { ComposerDictation } from '../chat/ComposerDictation'
import { WorkerModelQuestion } from '../interrupts/WorkerModelQuestion'
import { useT } from '../i18n'
import { FileQuestion, FileAnswerSummary } from './FileQuestion'
import { choiceLabel, isAnswered } from './answers'
import { phosphorIconByName } from '../extensions/extensionIcon'
import { Tooltip } from '../ui/Tooltip'
import { ChoiceRow, QuestionBlock, RecommendedTag, questionInset } from './QuestionBlock'

export function QuestionView({ question, number, selected, text, open, onOpen, onClose, onChange, placeholder, workerDetails, toolField, existingFiles }: {
  question: InterruptQuestion; number?: number; selected: string[]; text: string; open: boolean
  onOpen(): void; onClose(): void; onChange(selected: string[], text: string): void; placeholder?: string; workerDetails?: string; toolField?: ToolQuestionField
  /** Which of a file question's suggestions are still there. */
  existingFiles?(): Promise<string[]>
}) {
  const t = useT()
  const labelFor = (value: string) => toolField?.kind === 'boolean'
    ? t(value === 'true' ? 'externalTools:review.yes' : 'externalTools:review.no')
    : toolField?.labels?.[question.choices?.indexOf(value) ?? -1] ?? choiceLabel(question, value)
  const [note, setNote] = useState(!!text)
  const field = useRef<HTMLTextAreaElement>(null)
  // No resize grip: the field grows with its content from the 52px minimum.
  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    if (element.scrollHeight) element.style.height = `${element.scrollHeight + 2}px`
  }, [text, open, note])
  const answered = isAnswered(question, selected, text)
  const inset = questionInset(number).rows
  // A question that asks for an icon shows its options as tiles, when every option names an icon the library knows (Extensions REQ-001.4).
  const glyphs = question.choices?.length && question.choiceIcons?.length === question.choices.length ? question.choiceIcons.map(phosphorIconByName) : null
  const tiles = glyphs && glyphs.every(glyph => glyph !== null) ? glyphs : null
  return <QuestionBlock text={question.text} number={number} answered={answered} open={open} onOpen={onOpen} onClose={onClose}
    answer={question.file ? <FileAnswerSummary selected={selected} /> : [...selected.map(labelFor), text].filter(Boolean).join(' · ')}>
    {question.file ? <FileQuestion file={question.file} existing={existingFiles} inset={questionInset(number)} selected={selected} onOpen={onOpen} onChange={values => onChange(values, '')} /> : <div>
      {workerDetails && <div data-worker-details style={{whiteSpace:'pre-line',fontSize:12,lineHeight:1.55,color:'var(--text-secondary)',margin:`0 0 8px ${number === undefined ? 0 : 31}px`}}>{workerDetails}</div>}
      {question.modelPicker && (question.choices?.length ?? 0) > 5 ? <div style={{ marginTop:2, marginLeft: number === undefined ? 0 : 31 }}><WorkerModelQuestion question={question} value={selected[0]} onChange={value => { onOpen(); onChange(value ? [value] : [], text) }} /></div>
        : tiles ? <><div data-question-tiles role={question.multi ? 'group' : 'radiogroup'} aria-label={question.text} className="flex flex-wrap" style={{ gap: 8, marginLeft: inset, padding: '2px 0' }}>
          {question.choices!.map((choice, index) => {
            const checked = selected.includes(choice)
            const Glyph = tiles[index]!
            const label = labelFor(choice)
            return <Tooltip key={choice} label={label}><button type="button" role={question.multi ? 'checkbox' : 'radio'} aria-checked={checked} aria-label={label} data-question-tile={checked ? 'picked' : 'offered'}
              className="grid shrink-0 cursor-pointer place-items-center p-0"
              style={{ width: 44, height: 44, borderRadius: 9, border: `1px solid ${checked ? 'var(--focus-blue)' : 'var(--border-strong)'}`, background: 'var(--surface-0)', color: 'var(--panel-extension)' }}
              onClick={() => { onChange(question.multi ? checked ? selected.filter(value => value !== choice) : [...selected, choice] : [choice], text); if (!question.multi) onClose(); else onOpen() }}>
              <Glyph size={20} aria-hidden />
            </button></Tooltip>
          })}
        </div>{question.choiceRecommended?.[0] && <RecommendedTag style={{ display: 'block', margin: `4px 0 0 ${inset}px` }} />}</>
        : question.choices?.map((choice, index) => {
          const checked = selected.includes(choice)
          return <ChoiceRow key={choice} checked={checked} multi={question.multi} inset={inset} detail={question.choiceDetails?.[index] || undefined} recommended={question.choiceRecommended?.[index]}
            onPick={() => { onChange(question.multi ? checked ? selected.filter(value => value !== choice) : [...selected, choice] : [choice], text); if (!question.multi) onClose(); else onOpen() }}>{labelFor(choice)}</ChoiceRow>
        })}
      {!toolField && !!question.choices?.length && !note && <button type="button" className="text-muted" style={{ fontSize: 11.5, margin: `7px 0 0 ${number === undefined ? 0 : 31}px` }} onClick={() => { setNote(true); onOpen() }}>{t('context:questions.question.addNote')}</button>}
      {(toolField?.kind === 'number' || toolField?.kind === 'integer') ? <input type="number"
        min={toolField.min} max={toolField.max} step={toolField.kind === 'integer' ? 1 : 'any'}
        aria-label={t('context:questions.question.answerLabel', { question: question.text })}
        className="tool-question-number" value={text} onChange={event => onChange([], event.target.value)} />
        : (!question.choices?.length || note) && <div className="relative" style={{ margin: `8px 0 0 ${inset}px` }}>
          <textarea ref={field} onFocus={onOpen} aria-label={t('context:questions.question.answerLabel', { question: question.text })} value={text} placeholder={placeholder ?? t('context:questions.question.placeholder')}
            className="block w-full focus:border-agent outline-none placeholder:text-muted" style={{ minHeight: 52, padding: toolField ? '7px 9px' : '7px 44px 7px 9px', borderRadius: 7, resize: 'none', overflow: 'hidden',
              border: '1px solid var(--question-field-border, var(--border-strong))', background: 'var(--surface-0)', color: 'var(--text-primary)', fontSize: 12.5, lineHeight: 1.45 }} onChange={event => { onOpen(); onChange(selected, event.target.value) }} />
          {!toolField && <div className="absolute right-1 top-1"><ComposerDictation textareaRef={field} disabled={false} /></div>}
        </div>}
    </div>}
  </QuestionBlock>
}
