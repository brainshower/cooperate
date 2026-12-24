// Which data on a connected MCP server a source uses (REQ-007 c7, Build Spec C-2, board 17b):
// three numbered questions, the server, the data on it and the access, each collapsing to its
// answer. Together they are one answer to the agent's one question, kept in its draft as they
// are picked; a later part waits for the one before it.
import { useEffect, useState } from 'react'
import { isRefusal, type McpAnswer, type McpServerChoice } from '../../shared/extensionData'
import { shownText } from '../../shared/i18n/messageError'
import type { SourceServerQuestion } from '../../shared/types'
import { ServerNotes, writesBlocked } from '../extensions/sources/serverNotes'
import { useT } from '../i18n'
import { answeredParts, serverAnswer, serverAnswerWords } from './answers'
import { ChoiceRow, QuestionBlock, questionInset } from './QuestionBlock'

const PARTS = ['server', 'data', 'access'] as const
export type ServerPart = typeof PARTS[number]
const ACCESS = ['read-write', 'read'] as const

export function ServerQuestion({ workspaceId, text, source, number, selected, open, onOpen, onChange }: {
  workspaceId: string; text: string; source: SourceServerQuestion
  /** The first part's number; the other two follow it. */
  number?: number
  selected: string[]
  /** The part the user opened again, if any. */
  open: ServerPart | null
  onOpen(part: ServerPart | null): void; onChange(selected: string[]): void
}) {
  const t = useT()
  const [choices, setChoices] = useState<McpServerChoice[]>()
  const [error, setError] = useState('')
  // The same question arrives again as a new object whenever any draft is shared.
  const asked = JSON.stringify(source)
  useEffect(() => {
    let current = true
    // Read again as the user opens a part: what's connected, and its settings, may have changed.
    window.electronAPI.extensionItemAction({ action: 'serverQuestionChoices', workspaceId, question: JSON.parse(asked) }).then(reply => {
      if (!current) return
      if (Array.isArray(reply)) { setChoices(reply); setError('') }
      else if (isRefusal(reply)) setError(shownText(reply.message))
    }).catch(reason => { if (current) setError(String(reason)) })
    return () => { current = false }
  }, [workspaceId, asked, open])

  const answer = serverAnswer(selected), words = serverAnswerWords(answer)
  const answered = answeredParts({ text, serverSource: source }, selected, '')
  const server = choices?.find(choice => choice.id === answer.serverId)
  const blocked = source.access !== 'read-write' || writesBlocked(server)
  const inset = questionInset(number), line = { marginLeft: inset.text, fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-secondary)' }
  const pick = (next: Partial<McpAnswer>, part: ServerPart | null) => { onChange([JSON.stringify(next)]); onOpen(part) }
  const part = (index: number, words: string, answerText: string | undefined, content: React.ReactNode) => {
    const name = PARTS[index], done = answered > index
    return <QuestionBlock text={words} number={number === undefined ? undefined : number + index} answered={done} open={open === name || !done}
      answer={answerText} onOpen={() => onOpen(name)} onClose={() => onOpen(null)}>{content}</QuestionBlock>
  }
  const data = server?.datasets.length ? server.datasets.map(one => ({ id: one.id as string | null, name: one.name }))
    : server ? [{ id: null, name: t('extensions:sources.wholeServer') }] : []

  const dataQuestion = t('extensions:sources.serverDataQuestion', { extension: source.extensionTitle })
  // The whole server goes by its name.
  const accessQuestion = t('extensions:sources.serverAccessQuestion', { extension: source.extensionTitle, data: (answer.dataset === null ? undefined : words.data) ?? words.server })

  return <>
    {part(0, text, words.server, <>
      <div role="radiogroup" aria-label={text}>{choices?.map(choice => <ChoiceRow key={choice.id} checked={answer.serverId === choice.id} inset={inset.rows}
        onPick={() => choice.id === answer.serverId ? onOpen(null) : pick({ serverId: choice.id, serverName: choice.name }, null)}>{choice.name}</ChoiceRow>)}</div>
      {choices?.length === 0 && <p style={line}>{t('extensions:sources.noServer')}</p>}
      {error && <p role="alert" style={line}>{error}</p>}
    </>)}
    {answered > 0 && part(1, dataQuestion, words.data,
      <div role="radiogroup" aria-label={dataQuestion}>{data.map(one => <ChoiceRow key={one.id ?? ''} checked={answer.dataset === one.id} inset={inset.rows}
        onPick={() => one.id === answer.dataset ? onOpen(null) : pick({ serverId: answer.serverId, serverName: answer.serverName, dataset: one.id, ...(one.id !== null && { dataName: one.name }) }, null)}>{one.name}</ChoiceRow>)}</div>)}
    {answered > 1 && part(2, accessQuestion, words.access, <>
      <div role="radiogroup" aria-label={accessQuestion} className="grid gap-[2px]">{ACCESS.map(value => <ChoiceRow key={value} checked={answer.access === value} inset={inset.rows} disabled={value === 'read-write' && blocked}
        detail={value === 'read-write' ? t('extensions:sources.serverUndoChoice', { extension: source.extensionTitle }) : undefined}
        // Stays open once picked: what the choice brings with it is said under it.
        onPick={() => pick({ ...answer, access: value }, 'access')}>{t(value === 'read' ? 'context:sourceFile.read' : 'context:sourceFile.write')}</ChoiceRow>)}</div>
      {server && <ServerNotes server={server} data={words.data ?? server.name} dataset={answer.dataset ?? null} access={answer.access} extensionName={source.extensionTitle} inset={inset.text} />}
    </>)}
  </>
}
