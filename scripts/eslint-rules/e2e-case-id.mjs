// =============================================================================
// e2e/case-id — every E2E test title starts with its Test Plan case ID.
//
// The standard (.agents/skills/e2e-tests/references/standard.md §2): a title is
// `<case-id> <behavior>`, with one primary ID; other cases the test covers go in a
// `covers` annotation. IDs follow the grammar in .agents/skills/common/e2e-tests.project.md.
//
// Checked: the first argument of test(), test.skip(), test.fixme(), test.fail() and
// test.only() when it is a string or a template literal (a template must start with
// the ID as literal text). Not checked: describe/step/hooks, and files whose header
// has a `// NO-TRACE:` line (they prove no phase requirement, so have no case IDs).
// =============================================================================

import { issueTrace } from './e2e-test-body.mjs'

const ID = String.raw`(?:T-[EIA]-(?:\d{2,3}|[0-9]+[A-Za-z]?\.\d+\.\d{2,})|INV-\d+|AUX-\S+)`
const TITLE = new RegExp(`^${ID}\\s+\\S`)
const SECOND_ID = new RegExp(`^${ID}\\s+(T-[A-Z]+-\\S+|INV-\\S+|AUX-\\S+)\\s`)
const ANY_ID_FIRST = /^(T-[A-Z]+-\S+|INV-\S+|AUX-\S+)/
const MODIFIERS = new Set(['skip', 'fixme', 'fail', 'only'])

function isTestCall(callee) {
  if (callee.type === 'Identifier') return callee.name === 'test'
  return callee.type === 'MemberExpression' && !callee.computed &&
    callee.object.type === 'Identifier' && callee.object.name === 'test' &&
    callee.property.type === 'Identifier' && MODIFIERS.has(callee.property.name)
}

function titleText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  // An expression after the literal start counts as title text (`T-E-034 ${kind} …`).
  if (node.type === 'TemplateLiteral') return (node.quasis[0].value.cooked ?? '') + (node.expressions.length > 0 ? '…' : '')
  return null
}

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'E2E test titles start with one Test Plan case ID' },
    schema: [],
    messages: {
      missing: 'Start the title with its Test Plan case ID (e.g. "T-E-5B.1.04 …"); see .agents/skills/e2e-tests/references/standard.md §2. A file that proves no requirement says why in a `// NO-TRACE:` header line.',
      shape: 'Case ID "{{id}}" does not follow the ID grammar (.agents/skills/common/e2e-tests.project.md, Case-ID grammar).',
      several: 'One primary case ID per title; list "{{id}}" and any others in a `covers` annotation.',
    },
  },
  create(context) {
    const source = context.sourceCode ?? context.getSourceCode()
    const first = source.getFirstToken(source.ast)
    const noTrace = source.getAllComments().some(c => c.type === 'Line' && c.range[1] <= (first?.range[0] ?? 0) && /^\s*NO-TRACE:\s*\S/.test(c.value))
    const hasPlan = source.getAllComments().some(c => c.type === 'Line' && c.range[1] <= (first?.range[0] ?? 0) && /^\s*Test Plans?:/.test(c.value))
    if (noTrace) return {}
    return {
      CallExpression(node) {
        if (!isTestCall(node.callee) || node.arguments.length < 2 || (!hasPlan && issueTrace(node))) return
        const title = titleText(node.arguments[0])
        if (title === null) return
        if (TITLE.test(title)) {
          const second = SECOND_ID.exec(title)
          if (second) context.report({ node: node.arguments[0], messageId: 'several', data: { id: second[1] } })
          return
        }
        const first = ANY_ID_FIRST.exec(title)
        context.report({ node: node.arguments[0], ...(first ? { messageId: 'shape', data: { id: first[1] } } : { messageId: 'missing' }) })
      },
    }
  },
}
