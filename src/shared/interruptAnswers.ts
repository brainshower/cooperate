import type { Interrupt, InterruptAnswerDraft } from './types'

export function interruptAnswerSummary(record: Interrupt, draft: InterruptAnswerDraft): string {
  const questions = 'questions' in record.payload ? record.payload.questions : []
  return questions.flatMap((q, i) => draft.selected[i]?.length || draft.texts[i] ? [`${i + 1}. ${q.text} — ${[...(draft.selected[i] ?? []), draft.texts[i]].filter(Boolean).join(' · ')}`] : []).join('\n')
}
