// =============================================================================
// unit/case-id — a unit test's case ID, when it has one, follows the grammar.
//
// The standard (.agents/skills/unit-tests/references/standard.md §5): `<case-id> <behavior>`, one
// primary ID, the rest in a `// Covers:` comment; a test with no plan case has no ID. IDs
// follow .agents/skills/common/unit-tests.project.md, Case-ID grammar.
//
// Checked: the title of it/test/describe/suite and their modifiers (`.skip`, `.each(rows)`,
// `.skipIf(x)` …) when it is a string or a template that starts with literal text; and every
// `// Covers:` line: case IDs in the grammar, separated by ", ".
// =============================================================================

import { CASE_ID, COVERS_LINE, COVERS_SHAPE, ID_LIKE, TRACED_TITLE, titleText, vitestKind } from './unit-test-calls.mjs'

const COLON = new RegExp(`^${CASE_ID}:`)
const COLON_SPACES = new RegExp(`^(${CASE_ID}):(\\s*)`)
const PAIRED = new RegExp(`^${CASE_ID}/`)
const SECOND = new RegExp(`^${CASE_ID}\\s+((?:T-[A-Z]+-|AUX-|REQ-)\\S+)`)

export default {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: { description: 'Unit test case IDs follow the grammar: one ID, then a space and the behavior' },
    schema: [],
    messages: {
      colon: 'Write the case ID followed by a space, not a colon: "T-U-030 rejects …" (.agents/skills/unit-tests/references/standard.md §5).',
      paired: 'One case ID per title: keep the primary and list the others in a `// Covers:` comment above the test.',
      several: 'One case ID per title: move "{{id}}" to a `// Covers:` comment above the test.',
      coversShape: 'List the cases on a Covers line as case IDs separated by ", ": `// Covers: T-U-031, T-U-23.1.05` (.agents/skills/unit-tests/references/standard.md §5).',
      shape: '"{{id}}" is not a unit case ID (.agents/skills/common/unit-tests.project.md, Case-ID grammar). Use the plan\'s T-U-/T-I- ID, or drop it and state the behavior.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value.trim()
          if (comment.type === 'Line' && COVERS_LINE.test(text) && !COVERS_SHAPE.test(text)) context.report({ loc: comment.loc, messageId: 'coversShape' })
        }
      },
      CallExpression(node) {
        if (!vitestKind(node)) return
        const title = titleText(node.arguments[0])
        if (title === null || !ID_LIKE.test(title)) return
        const at = { node: node.arguments[0] }
        if (COLON.test(title)) {
          // The ID starts right after the opening quote or backtick; the colon and any spaces become one space.
          const [, id, spaces] = COLON_SPACES.exec(title)
          const colon = node.arguments[0].range[0] + 1 + id.length
          return context.report({ ...at, messageId: 'colon', fix: (fixer) => fixer.replaceTextRange([colon, colon + 1 + spaces.length], ' ') })
        }
        if (PAIRED.test(title)) return context.report({ ...at, messageId: 'paired' })
        if (TRACED_TITLE.test(title)) {
          const second = SECOND.exec(title)
          if (second) context.report({ ...at, messageId: 'several', data: { id: second[1] } })
          return
        }
        context.report({ ...at, messageId: 'shape', data: { id: ID_LIKE.exec(title)[0] } })
      },
    }
  },
}
