import { englishText, type MessageRef } from '../../shared/i18n'
import type { SkillDiagnostic, SkillProblem } from '../../shared/skills'

export function unclosedHeaderLine(content: string): number | null {
  const lines = content.split(/\r?\n/)
  if (lines[0] !== '---' || lines.slice(1).some((l) => l.trim() === '---'))
    return null
  let last = 1
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]
    if (/^[\w-]+\s*:/.test(line) || (last > 1 && /^\s+\S/.test(line))) last = index + 1
    else break
  }
  return last
}
/** A problem whose sentence is ours: the row shows `messageRef`; `text` is the
 *  same sentence in English. */
function ownProblem(
  kind: SkillProblem['kind'],
  severity: SkillProblem['severity'],
  key: OwnProblemKey,
  params?: MessageRef['params'],
): SkillProblem {
  const messageRef: MessageRef = { key: `settings:ai.skills.problems.${key}`, ...(params ? { params } : {}) }
  return { kind, severity, text: englishText(messageRef), messageRef, action: 'edit' }
}
type OwnProblemKey =
  | 'headerNotClosed'
  | 'noDescription'
  | 'nameCharacters'
  | 'nameEdgeHyphen'
  | 'nameDoubleHyphen'
  | 'nameTooLong'
  | 'descriptionTooLong'

/** The problem for a header block that is never closed, or null when the
 *  header is fine. Found from the file's content, not from a diagnostic. */
export function headerNotClosedProblem(content: string): SkillProblem | null {
  const line = unclosedHeaderLine(content)
  return line === null ? null : ownProblem('header-not-closed', 'error', 'headerNotClosed', { line })
}
/** The length the skills check puts in brackets at the end of its message. */
const lengthIn = (message: string): string => message.match(/\((\d+)\)/)?.[1] ?? '?'
// The messages matched below are written by the bundled skills check (the
// agent runtime's validator), not by this app.
export function skillProblem(
  diagnostic: SkillDiagnostic,
  loaded: boolean,
  content = '',
): SkillProblem | null {
  if (diagnostic.type === 'collision') return null
  const message = diagnostic.message
  if (/not a markdown file|failed to read|could not read/i.test(message))
    throw new Error(message)
  const severity = loaded ? 'warning' : 'error'
  const header = headerNotClosedProblem(content)
  if (header) return header
  if (message === 'description is required')
    return ownProblem('no-description', severity, 'noDescription')
  if (/name contains invalid characters/.test(message))
    return ownProblem('name-invalid', severity, 'nameCharacters')
  if (/name must not start or end/.test(message))
    return ownProblem('name-invalid', severity, 'nameEdgeHyphen')
  if (/name must not contain consecutive/.test(message))
    return ownProblem('name-invalid', severity, 'nameDoubleHyphen')
  if (/name exceeds 64/.test(message))
    return ownProblem('name-invalid', severity, 'nameTooLong', { length: lengthIn(message) })
  if (/description exceeds 1024/.test(message))
    return ownProblem('description-too-long', severity, 'descriptionTooLong', { length: lengthIn(message) })
  return {
    kind: /yaml|parse frontmatter|invalid.*header/i.test(message)
      ? 'invalid-header'
      : 'other',
    severity,
    text: message,
    action: 'edit',
  }
}
