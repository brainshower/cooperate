// Builds what the ask_user chat row shows: every question, every option offered,
// what was picked, any notes, and the outcome. New results carry structured
// details; older ones are read back from the result text.
import type { ToolMessage } from './codingStore'
import { readAskUserDetails, type AskUserDetails, type AskUserQuestionRecord } from '../../shared/askUserDetails'

/** `closed`: its chat was closed while it waited (recorded by the ask-user tool). */
export type AskUserState = 'waiting' | 'answer' | 'reply' | 'cancel' | 'decline' | 'timeout' | 'stopped' | 'failed' | 'closed'

export interface AskUserViewQuestion {
  question: string
  /** Option labels in the order offered; empty for a free-text question. */
  options: string[]
  /** One icon name per option, in the same order; present only when every option names one. */
  icons?: string[]
  multi: boolean
  picked: string[]
  /** A note typed beside the options. */
  note: string
  /** What was typed for a question with no options. */
  typed: string
  answered: boolean
}

export interface AskUserView {
  state: AskUserState
  questions: AskUserViewQuestion[]
  answeredCount: number
  /** Notes that can't be matched to one question (older answers). */
  overallNote?: string
  mergedNames?: string[]
  timeoutSeconds?: number
  onTimeout?: string
  error?: string
  /** Neither structured details nor a known result format: show the raw text. */
  raw?: string
}

function argQuestions(args: unknown): AskUserQuestionRecord[] {
  const a = (args ?? {}) as { questions?: unknown; question?: unknown }
  if (Array.isArray(a.questions)) return readAskUserDetails({ resolution: 'answer', questions: a.questions })?.questions ?? []
  return typeof a.question === 'string' ? [{ question: a.question }] : []
}

/** Older merged notes are `question\nnote` blocks joined by blank lines, or the
 *  bare note when there was one question. Returns per-question notes when every
 *  block matches a question, otherwise undefined. */
export function splitMergedNotes(text: string, questions: AskUserQuestionRecord[]): string[] | undefined {
  if (questions.length === 1) return [text.trim()]
  const notes = questions.map(() => '')
  for (const block of text.split('\n\n')) {
    const at = block.indexOf('\n')
    const index = at < 0 ? -1 : questions.findIndex(q => q.question === block.slice(0, at))
    if (index < 0) return undefined
    notes[index] = block.slice(at + 1).trim()
  }
  return notes
}

/** Option labels found in a comma-joined answer line, in offered order. */
function pickedFrom(line: string, options: string[]): string[] {
  const padded = `, ${line}, `
  return options.filter(label => padded.includes(`, ${label}, `))
}

/** Older replies listed earlier picks as `Already picked: 1. Question — A · B · note` lines. */
function legacyPicked(result: string, questions: AskUserQuestionRecord[]): Pick<AskUserDetails, 'answers' | 'notes'> {
  const at = result.indexOf('\nAlready picked: ')
  if (at < 0) return { answers: [] }
  const answers: string[][] = questions.map(() => [])
  const notes: string[] = questions.map(() => '')
  for (const line of result.slice(at + '\nAlready picked: '.length).split('\n')) {
    const body = line.replace(/^\d+\. /, '')
    const i = questions.findIndex(q => body.startsWith(`${q.question} — `))
    if (i < 0) continue
    const options = questions[i].options?.map(o => o.label) ?? []
    for (const part of body.slice(questions[i].question.length + 3).split(' · ')) {
      if (options.includes(part)) answers[i].push(part)
      else notes[i] = notes[i] ? `${notes[i]} · ${part}` : part
    }
  }
  return { answers, ...(notes.some(Boolean) ? { notes } : {}) }
}

/** Reads a result written before the extension recorded structured details. */
export function parseLegacyResult(result: string, questions: AskUserQuestionRecord[]): AskUserDetails | undefined {
  const base = { questions, answers: [] as string[][] }
  if (result.startsWith('The user declined')) return { ...base, resolution: 'decline' }
  if (result.startsWith('The user dismissed')) return { ...base, resolution: 'cancel' }
  const timeout = /^No answer within (\d+(?:\.\d+)?) seconds; disposition: (\w+)\./.exec(result)
  if (timeout) return { ...base, resolution: 'timeout', timeoutSeconds: Number(timeout[1]), onTimeout: timeout[2] }
  if (result.startsWith('The user replied in the chat instead')) return { ...base, resolution: 'reply', ...legacyPicked(result, questions) }
  if (!result.startsWith('The user answered:')) return undefined
  // The merged notes run to the end, less any trailing note about other agents.
  const ownWords = result.indexOf('\n- (in their own words) ')
  const text = ownWords < 0 ? undefined : result.slice(ownWords + '\n- (in their own words) '.length).replace(/\n\(The human answered this once for you and [^\n]*\)$/, '')
  const entries: { head: string; body: string[] }[] = []
  for (const line of (ownWords < 0 ? result : result.slice(0, ownWords)).split('\n').slice(1)) {
    if (line.startsWith('- ')) entries.push({ head: line.slice(2), body: [] })
    else if (line.startsWith('  ') && entries.length) entries[entries.length - 1].body.push(line.slice(2))
  }
  const answers: string[][] = []
  const notes: string[] = []
  entries.forEach(entry => {
    const i = questions.findIndex(q => q.question === entry.head)
    if (i < 0) return
    const line = entry.body[0] ?? ''
    const options = questions[i].options?.map(o => o.label) ?? []
    const picked = line === '(no answer)' || line === '(no option picked)' ? [] : options.length ? pickedFrom(line, options) : []
    answers[i] = picked
    const note = entry.body.find(l => l.startsWith('Note: '))?.slice('Note: '.length)
    if (note) notes[i] = note
    else if (!options.length && line !== '(no answer)') notes[i] = line
    else if (options.length && !picked.length && line !== '(no answer)' && line !== '(no option picked)') notes[i] = line
  })
  if (!answers.some(Boolean) && !notes.some(Boolean) && !text) return undefined
  const filled = questions.map((_q, i) => answers[i] ?? [])
  const anyNotes = notes.some(Boolean)
  return { ...base, resolution: 'answer', answers: filled, ...(anyNotes ? { notes: questions.map((_q, i) => notes[i] ?? '') } : {}), ...(text ? { text } : {}) }
}

export function buildAskUserView(msg: ToolMessage): AskUserView {
  const fromArgs = argQuestions(msg.args)
  const running = msg.status === 'pending' || msg.status === 'running'
  const failed = msg.status === 'error' || msg.status === 'denied'
  const details = msg.askUser ?? (!running && !failed && msg.result ? parseLegacyResult(msg.result, fromArgs) : undefined)
  const records = details?.questions.length ? details.questions : fromArgs

  let notes = details?.notes
  let overallNote: string | undefined
  if (!notes && details?.text) {
    notes = splitMergedNotes(details.text, records)
    if (!notes) overallNote = details.text
  }
  const questions = records.map((q, i): AskUserViewQuestion => {
    const options = q.options?.map(o => o.label) ?? []
    const picked = (details?.answers[i] ?? []).filter(v => v.trim())
    const written = notes?.[i]?.trim() ?? ''
    const typed = options.length ? '' : written || picked.join(', ')
    const note = options.length ? written : ''
    const icons = (q.options ?? []).flatMap(o => o.icon ? [o.icon] : [])
    return { question: q.question, options, ...(options.length && icons.length === options.length ? { icons } : {}), multi: !!q.multiSelect, picked: options.length ? picked : [], note, typed, answered: !!(picked.length || written || typed) }
  })
  const state: AskUserState = running ? 'waiting'
    : failed ? (/abort|stopp?ed|interrupt/i.test(msg.error ?? '') ? 'stopped' : 'failed')
    : details?.resolution ?? 'answer'
  return {
    state,
    questions,
    answeredCount: questions.filter(q => q.answered).length,
    ...(overallNote ? { overallNote } : {}),
    ...(details?.mergedNames ? { mergedNames: details.mergedNames } : {}),
    ...(details?.timeoutSeconds !== undefined ? { timeoutSeconds: details.timeoutSeconds, onTimeout: details.onTimeout } : {}),
    ...(failed && msg.error ? { error: msg.error.split('\n').find(Boolean) } : {}),
    ...(!running && !failed && !details && msg.result ? { raw: msg.result } : {}),
  }
}
