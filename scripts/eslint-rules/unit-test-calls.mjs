// =============================================================================
// Shared by the unit-test lint rules: which calls are Vitest tests and suites, their
// titles, the case-ID grammar and the file's header comments.
//
// The grammar is .agents/skills/common/unit-tests.project.md, Case-ID grammar; the header and
// title rules are .agents/skills/unit-tests/references/standard.md §4–§5.
// =============================================================================

export const CASE_ID = String.raw`(?:T-[UI]-(?:\d{2,3}|[0-9]+[A-Za-z]?(?:\.[A-Z]?\d+){2,}[a-z]?)|AUX-[0-9][0-9A-Za-z.]*)`
/** A case ID inside text, read whole: `T-U-23.2.12`, never just its `T-U-23`. Use with the g flag. */
export const CASE_ID_TOKEN = String.raw`(?<![\w.-])` + CASE_ID + String.raw`(?![\w.])`
/** A title that starts with a valid case ID followed by the behavior. */
export const TRACED_TITLE = new RegExp(`^${CASE_ID}\\s+\\S`)
/** A header plan line in the standard's shape: `Test Plan: <key> §<section>` (or several). */
export const PLAN_LINE_SHAPE = /^Test Plans?: [a-z0-9][a-z0-9-]* §[\w.]+(?:, [a-z0-9][a-z0-9-]* §[\w.]+)*\s*$/
/** A title that starts with something shaped like an ID, valid or not. */
export const ID_LIKE = /^(?:T-[A-Z]+-[0-9]\S*|AUX-\S+|REQ-\S+|[A-Z]-[A-Z]-\S+|C-\d\S*)/

const TEST_NAMES = new Set(['it', 'test'])
const SUITE_NAMES = new Set(['describe', 'suite'])

/** The base name of a Vitest call: `it`, `test.skip`, `it.each(rows)`, `it.skipIf(x)` → it/test/describe. */
function baseName(callee) {
  let node = callee
  while (node) {
    if (node.type === 'Identifier') return node.name
    if (node.type === 'MemberExpression') node = node.object
    else if (node.type === 'CallExpression') node = node.callee
    else return null
  }
  return null
}

/** 'test', 'suite' or null for any other call. */
export function vitestKind(node) {
  if (node.type !== 'CallExpression' || node.arguments.length < 2) return null
  const name = baseName(node.callee)
  if (TEST_NAMES.has(name)) return 'test'
  if (SUITE_NAMES.has(name)) return 'suite'
  return null
}

/** A title's literal text; a template counts by its literal start. Null when not literal. */
export function titleText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral') return (node.quasis[0].value.cooked ?? '') + (node.expressions.length > 0 ? '…' : '')
  return null
}

export const isTraced = (title) => title !== null && TRACED_TITLE.test(title)

const DIRECTIVE = /^\s*(?:@vitest-environment\b|eslint-|global\s|ts-(?:check|nocheck))/

/** The `//` lines before the file's first token, without tool directives. */
export function headerLines(sourceCode) {
  const first = sourceCode.ast.tokens[0]
  const end = first ? first.range[0] : Infinity
  return sourceCode.getAllComments()
    .filter((comment) => comment.type === 'Line' && comment.range[1] <= end && !DIRECTIVE.test(comment.value))
    .map((comment) => comment.value.trim())
}

/** The statement a call belongs to (the call itself when it's not inside an expression statement). */
export function statementOf(node) {
  return node.parent?.type === 'ExpressionStatement' ? node.parent : node
}

/** The `//` lines directly above a statement: contiguous, with no blank line between. */
export function commentBlockAbove(sourceCode, statement) {
  const lines = []
  let line = statement.loc.start.line
  for (const comment of sourceCode.getCommentsBefore(statement).reverse()) {
    if (comment.type !== 'Line' || comment.loc.end.line !== line - 1) break
    lines.unshift(comment.value.trim())
    line = comment.loc.start.line
  }
  return lines
}

/** A `Covers:` line: plan cases a test proves besides the one in its title, or cites when its title has none. */
export const COVERS_LINE = /^Covers:/
export const COVERS_SHAPE = new RegExp(`^Covers: ${CASE_ID}(?:, ${CASE_ID})*\\s*$`)

const cites = (sourceCode, node) => commentBlockAbove(sourceCode, statementOf(node)).some((line) => COVERS_LINE.test(line))

/**
 * The call that traces a test or suite to a plan case: the call itself when its title has an
 * ID or a `Covers:` line sits above it, else the nearest enclosing suite that does; null if none.
 */
export function tracingCall(sourceCode, node) {
  for (let call = node; call; call = call.parent) {
    if (call !== node && vitestKind(call) !== 'suite') continue
    if (isTraced(titleText(call.arguments[0])) || cites(sourceCode, call)) return call
  }
  return null
}
