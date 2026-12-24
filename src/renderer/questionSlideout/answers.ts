import { paidModelLabel } from '../../shared/modelPaymentLabel'
import type { Interrupt, InterruptAnswerDraft, InterruptQuestion } from '../../shared/types'
import type { McpAnswer } from '../../shared/extensionData'
import { i18n, messageText, t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { interruptAnswerSummary } from '../../shared/interruptAnswers'
export type AnswerDraft = InterruptAnswerDraft
export function questionsFor(record: Interrupt) { return 'questions' in record.payload ? record.payload.questions : [] }
export function initialAnswer(record: Interrupt): AnswerDraft {
  const questions = questionsFor(record)
  return { selected: questions.map(q => q.modelPicker && q.suggestedModel ? [q.suggestedModel] : []), texts: questions.map(() => ''), modelTouched: false }
}
/** A file answer uses the same three strings in the saved draft and the agent's reply:
 *  full path, granted access, and the native dialog mode. Drafts may have just one part. */
export function isAnswered(question: InterruptQuestion, selected: string[], text: string) {
  if (question.serverSource) return answeredParts(question, selected, text) === 3
  if (!question.file) return selected.length > 0 || text.length > 0
  const [path, access, mode] = selected
  return !!path && (access === 'read' || access === 'read-write') && (mode === 'open' || mode === 'create')
}
/** A server question's answer so far: the server, then the data on it, then the access. The draft
 *  keeps the parts picked, and only a whole answer is sent. */
export function serverAnswer(selected: string[]): Partial<McpAnswer> {
  try {
    const answer: unknown = JSON.parse(selected[0] ?? '')
    return answer && typeof answer === 'object' ? answer : {}
  } catch { return {} }
}
/** How many numbered questions one asks for: the server, its data and the access are one each (board 17b). */
export const questionParts = (question: InterruptQuestion) => question.serverSource ? 3 : 1
export const partCount = (questions: InterruptQuestion[]) => questions.reduce((count, question) => count + questionParts(question), 0)
export function answeredParts(question: InterruptQuestion, selected: string[], text: string): number {
  if (!question.serverSource) return isAnswered(question, selected, text) ? 1 : 0
  const { serverId, dataset, access } = serverAnswer(selected)
  return !serverId ? 0 : dataset !== null && typeof dataset !== 'string' ? 1 : access === 'read' || access === 'read-write' ? 3 : 2
}
export function answerValue(record: Interrupt, draft: AnswerDraft): NonNullable<Interrupt['answer']> {
  const questions = questionsFor(record)
  const text = draft.texts.flatMap((value, index) => value.length ? [questions.length === 1 || (record.reason === 'authorize' && questions.some(q => q.modelPicker)) ? value : `${questions[index]?.text}\n${value}`] : []).join('\n\n')
  // Several agent questions also keep one note per question, so the chat can show each note under its question.
  const notes = text && record.source === 'ask_user' && questions.length > 1 ? { notes: draft.texts.map(value => value.trim()) } : {}
  const choices = draft.selected.map((values, i) => (questions[i]?.file || questions[i]?.serverSource) && !isAnswered(questions[i], values, '') ? [] : values)
  return { choices, ...(text ? { text } : {}), ...notes }
}
/** What a person reads for a choice. Host-authored choices carry a label beside the answer
 *  value; any other choice (an agent's own, a model name, an older record) is its own label. */
export function choiceLabel(question: Pick<InterruptQuestion, 'choices' | 'choiceLabels' | 'modelPicker'> | undefined, value: string): string {
  const ref = question?.choiceLabels?.[question.choices?.indexOf(value) ?? -1]
  if (ref && i18n.exists(ref.key)) return messageText(ref)
  const model=question?.modelPicker?.find(model=>`${model.provider}/${model.id}`===value)
  return model ? paidModelLabel(model) : value
}
/** Each part of a server answer, by the name the user picked it by. */
export function serverAnswerWords({ serverId, serverName, dataset, dataName, access }: Partial<McpAnswer>) {
  return { server: serverName ?? serverId, data: dataset === null ? t('extensions:sources.wholeServer') : dataName ?? dataset,
    access: access && t(access === 'read' ? 'context:sourceFile.read' : 'context:sourceFile.write') }
}
/** The answers so far, as shown and copied in the slideout: choices by their labels. */
export function answerSummary(record: Interrupt, draft: AnswerDraft): string {
  const questions = questionsFor(record)
  return interruptAnswerSummary(record, { ...draft, selected: draft.selected.map((values, index) => questions[index]?.serverSource ? Object.values(serverAnswerWords(serverAnswer(values))).filter(word => word !== undefined) : values.map(value => choiceLabel(questions[index], value))) })
}
export function headerText(names: string[]): string {
  return names.length === 1 ? t('context:questions.header.asking', { name: names[0] }) : names.length === 2 ? t('context:questions.header.askingTwo', { first: names[0], second: names[1] }) : t('context:questions.header.askingMore', { first: names[0], count: names.length - 1 })
}
export function stoppedReason(record: Interrupt): string | undefined {
  const name = record.actor.displayName
  if (record.resolution === 'timeout') {
    const seconds = (record.timeoutMs ?? 0) / 1000
    return seconds >= 60 && seconds % 60 === 0
      ? t('context:questions.stopped.timeoutMinutes', { count: seconds / 60, name })
      : t('context:questions.stopped.timeoutSeconds', { count: seconds, name })
  }
  if (record.cancelledBy === 'stop' || record.cancelledBy === 'asker-exit') return t('context:questions.stopped.wasStopped', { name })
}
/** Electron wraps a main-side rejection in its channel name; people only need the reason. */
export function sendFailure(error: unknown): string {
  return shownText(error instanceof Error ? error.message : String(error)).replace(/^(?:Error: )?Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/, '')
}
