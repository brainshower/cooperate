// The English texts the sources answer with (`englishT` of these keys). Read from the English
// locale file itself: the journal never goes through the translation layer (REQ-005, T-U-24.1.06).
import extensions from '../../shared/i18n/locales/en/extensions.json'

// REQ-055 AC4: a coded `bad-args` refusal is the caller's argument check (layer `model-args`)
// unless it is one of the few that refuse for another reason. Those keep the code they were
// answered with, but are journalled with the layer Research §5.17.2 gives them, or none when
// no layer fits (REQ-052 AC3: never guess). The approval answers (`installs.approvalGone`,
// `installation.alreadyAnswered`) are left out: only the user's card sends them, and no agent
// tool or CLI call reaches them.

type Refusal = { layer: 'policy'; rule: string } | { layer?: undefined }

/** `[start, end]` of a message with one `{{folder}}` in it, as the source builds it. */
function folderMessage(template: string): [string, string] {
  const [start = '', end = ''] = template.split('{{folder}}')
  return [start, end]
}

const NOT_ARGUMENT_REFUSALS: Array<{ matches: (message: string) => boolean; refusal: Refusal }> = [
  // The panel owner is changed only through claims: a rule the host holds to, not an argument.
  ...[extensions.api.ownerManagedByClaims, 'Panel owner is managed by the claim store'].map(text => ({
    matches: (message: string) => message === text,
    refusal: { layer: 'policy' as const, rule: text },
  })),
  // A folder CoOperate can't read or write: the file system's answer, not the caller's
  // arguments nor CoOperate's own code, so no layer.
  ...[extensions.installation.folderUnreadable, extensions.installation.folderUnwritable].map(template => {
    const [start, end] = folderMessage(template)
    return { matches: (message: string) => message.startsWith(start) && message.endsWith(end) && message.length > start.length + end.length, refusal: {} }
  }),
]

/** A refusal's `validation`, its parts cut to size; undefined when it has none. */
export function validationOf(value: unknown) {
  const { argument, rule, message } = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const out = {
    ...(typeof argument === 'string' && argument && { argument: argument.slice(0, 200) }),
    ...(typeof rule === 'string' && rule && { rule: rule.slice(0, 200) }),
    ...(typeof message === 'string' && message && { message: message.slice(0, 400) }),
  }
  return Object.keys(out).length ? out : undefined
}

/** The layer and validation of a coded `bad-args` refusal answered with `message`. */
export function badArgsRecord(message: string, validation?: unknown):
  { layer: 'model-args' | 'policy'; validation: Record<string, string> } | Record<string, never> {
  const known = NOT_ARGUMENT_REFUSALS.find(entry => entry.matches(message))?.refusal
  if (known) return known.layer ? { layer: known.layer, validation: { rule: known.rule } } : {}
  const kept = validationOf(validation) ?? (message ? { message: message.slice(0, 400) } : undefined)
  return kept ? { layer: 'model-args', validation: kept } : {}
}
