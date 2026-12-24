// The structured outcome the cate-ask-user extension returns in its tool result
// `details`. The chat keeps it on the ask_user message so the row can show every
// question, every option offered, what was picked, and any notes.

/** `closed`: its chat was closed while it waited (not a skip). */
export type AskUserResolution = 'answer' | 'reply' | 'cancel' | 'decline' | 'timeout' | 'closed'

/** A choice as the agent gave it. */
export interface AskUserOption { label: string; icon?: string; description?: string; recommended?: boolean }

/** Skills from before options had `recommended` marked one with this description. */
const recommends = (option: AskUserOption) => option.recommended === true || option.description?.trim().toLowerCase() === 'recommended'

/** Recommended choices come first. When only one can be picked, only the first of them counts. */
export function orderedOptions(options: AskUserOption[], multi?: boolean): AskUserOption[] {
  const flagged = options.map(({ recommended: _r, ...option }) => ({ ...option, ...(recommends({ ...option, recommended: _r }) ? { recommended: true } : {}) }))
  const marked = flagged.filter(option => option.recommended)
  const kept = multi ? marked : marked.slice(0, 1)
  return [...kept, ...flagged.filter(option => !kept.includes(option)).map(({ recommended: _r, ...option }) => option)]
}

export interface AskUserQuestionRecord {
  serverSource?: import('./types').SourceServerQuestion
  file?: import('./types').SourceFileQuestion
  question: string
  /** `icon` is the Phosphor name the agent gave the option, when it gave one. */
  options?: AskUserOption[]
  multiSelect?: boolean
}

export interface AskUserDetails {
  resolution: AskUserResolution
  questions: AskUserQuestionRecord[]
  /** Picked option labels, one list per question. */
  answers: string[][]
  /** One typed note per question. Absent on answers sent before notes were kept per question. */
  notes?: string[]
  /** Older answers: every typed note merged into one block. */
  text?: string
  mergedNames?: string[]
  timeoutSeconds?: number
  onTimeout?: string
}

const RESOLUTIONS: readonly AskUserResolution[] = ['answer', 'reply', 'cancel', 'decline', 'timeout', 'closed']
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

/** Narrows a tool result's `details`. Undefined for results from before the
 *  extension recorded a resolution; those fall back to the result text. */
export function readAskUserDetails(details: unknown): AskUserDetails | undefined {
  if (!details || typeof details !== 'object') return undefined
  const d = details as Record<string, unknown>
  if (!RESOLUTIONS.includes(d.resolution as AskUserResolution) || !Array.isArray(d.questions)) return undefined
  const questions = d.questions.flatMap((raw): AskUserQuestionRecord[] => {
    if (!raw || typeof raw !== 'object') return []
    const q = raw as Record<string, unknown>
    if (typeof q.question !== 'string') return []
    const given = Array.isArray(q.options)
      ? q.options.flatMap((o): AskUserOption[] => {
        if (!o || typeof o !== 'object' || typeof (o as { label?: unknown }).label !== 'string') return []
        const icon = (o as { icon?: unknown }).icon
        const { description, recommended } = o as { description?: unknown; recommended?: unknown }
        return [{ label: (o as { label: string }).label, ...(typeof icon === 'string' && icon.trim() ? { icon: icon.trim() } : {}),
          ...(typeof description === 'string' ? { description } : {}), ...(recommended === true ? { recommended: true } : {}) }]
      })
      : undefined
    // The same order the question slide-out shows; the row itself shows only labels and icons.
    const options = given && orderedOptions(given, q.multiSelect === true).map(({ label, icon }) => ({ label, ...(icon ? { icon } : {}) }))
    return [{ question: q.question, ...(options?.length ? { options } : {}), ...(q.multiSelect === true ? { multiSelect: true } : {}) }]
  })
  return {
    resolution: d.resolution as AskUserResolution,
    questions,
    answers: Array.isArray(d.answers) ? d.answers.map(strings) : [],
    ...(Array.isArray(d.notes) ? { notes: strings(d.notes) } : {}),
    ...(typeof d.text === 'string' && d.text ? { text: d.text } : {}),
    ...(strings(d.mergedNames).length ? { mergedNames: strings(d.mergedNames) } : {}),
    ...(typeof d.timeoutSeconds === 'number' ? { timeoutSeconds: d.timeoutSeconds } : {}),
    ...(typeof d.onTimeout === 'string' ? { onTimeout: d.onTimeout } : {}),
  }
}

/** The questions of an `ask_user` call as the question slide-out answers them.
 *  `choiceIcons` is set only when every option of a question names an icon
 *  (Extensions REQ-001.4). */
export function askUserInterruptQuestions(questions: AskUserQuestionRecord[]): import('./types').InterruptQuestion[] {
  return questions.map(q => {
    const options = q.options && orderedOptions(q.options, q.multiSelect)
    const details = options?.map(o => recommends({ label: '', description: o.description }) ? '' : o.description?.trim() ?? '')
    return {
      text: q.question,
      ...(q.serverSource && { serverSource: q.serverSource }),
      ...(q.file ? { file: q.file } : {}),
      ...(options ? { choices: options.map(o => o.label) } : {}),
      ...(options?.length && options.every(o => typeof o.icon === 'string' && o.icon.trim()) ? { choiceIcons: options.map(o => o.icon!.trim()) } : {}),
      ...(details?.some(Boolean) ? { choiceDetails: details } : {}),
      ...(options?.some(o => o.recommended) ? { choiceRecommended: options.map(o => !!o.recommended) } : {}),
      ...(q.multiSelect ? { multi: true } : {}),
    }
  })
}
