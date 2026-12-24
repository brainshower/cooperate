import fs from 'node:fs'
import path from 'node:path'
import type { InterruptQuestion, SourceFileQuestion } from '../../shared/types'
import { sourceFileExtensions } from '../../shared/sourceFileExtensions'

/** More than this is a search result, not a suggestion. */
const LIMIT = 3

/** Whether `file` is there and is the kind of thing this question asks for. */
export function fitsQuestion(question: SourceFileQuestion, file: string): boolean {
  try {
    const stat = fs.statSync(file)
    if (question.kind === 'markdown-folder') return stat.isDirectory()
    const format = path.extname(file).slice(1).toLowerCase()
    return stat.isFile() && format !== 'numbers' && sourceFileExtensions(question.kind, question.formats).includes(format)
  } catch { return false }
}

/** Keeps the agent's suggestions a person can judge by reading them: real files of the right kind on
 *  this computer, by their full path, no more than three. What's left out leaves the plain file question. */
export function checkedSuggestions(questions: InterruptQuestion[], local: boolean): InterruptQuestion[] {
  return questions.map(question => {
    if (!question.file?.suggestions) return question
    const { suggestions, ...file } = question.file
    const found = !local || !Array.isArray(suggestions) ? [] : suggestions.flatMap(given => {
      // A name that hides or reorders its own letters can't be judged by reading it.
      if (typeof given !== 'string' || !path.isAbsolute(given)) return []
      try {
        const real = fs.realpathSync.native(given)
        return !/[\p{Cc}\p{Cf}]/u.test(real) && fitsQuestion(file, real) ? [real] : []
      } catch { return [] }
    })
    const kept = [...new Set(found)].slice(0, LIMIT)
    return { ...question, file: { ...file, ...(kept.length ? { suggestions: kept } : {}) } }
  })
}

/** The suggestions an answer confirms. A file chosen in a dialog isn't one: the dialog approved it. */
export function confirmedSuggestions(questions: InterruptQuestion[], choices: string[][] | undefined): { file: SourceFileQuestion; path: string }[] {
  return questions.flatMap((question, i) => {
    const [chosen, access, mode] = choices?.[i] ?? []
    return question.file?.suggestions?.includes(chosen) && mode === 'open' && (access === 'read' || access === 'read-write') ? [{ file: question.file, path: chosen }] : []
  })
}

/** Still the same real file, and still of the right kind. */
export function stillThere(question: SourceFileQuestion, file: string): boolean {
  try { return fs.realpathSync.native(file) === file && fitsQuestion(question, file) } catch { return false }
}
