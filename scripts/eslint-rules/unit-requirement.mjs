// =============================================================================
// unit/requirement — a test from a plan case states the requirement it proves.
//
// The standard (.agents/skills/unit-tests/references/standard.md §5): directly above the test, or
// above the describe that carries its case ID (in its title or a `// Covers:` line), a
// comment in the EARS template,
//   // Requirement: REQ-012: When <trigger>, the <system> shall <response>.
//   // Requirement (draft): …                  (until a reviewer confirms it)
// The statement may wrap onto following comment lines. Whether a draft is confirmed and
// whether the requirement text changed since are for the status script and the register.
// =============================================================================

import { commentBlockAbove, statementOf, tracingCall, vitestKind } from './unit-test-calls.mjs'

const START = /^Requirement(?: \(draft\))?:/
const FIELD = /^[A-Z][\w -]*(?: \([a-z]+\))?:/
// Optional requirement IDs, optional EARS conditions (When/While/If/Where …,), then "… shall …."
const EARS = /^Requirement(?: \(draft\))?: (?:(?:REQ|INV)-[\w.-]+(?:, (?:REQ|INV)-[\w.-]+)*: )?(?:(?:When|While|If|Where) [^,]+, )*\S.* shall \S.*\.$/

/** The statement with its continuation lines joined, or null when there is none. */
export function requirementStatement(lines) {
  const start = lines.findIndex((line) => START.test(line))
  if (start < 0) return null
  const parts = [lines[start]]
  for (const line of lines.slice(start + 1)) {
    if (FIELD.test(line)) break
    parts.push(line)
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'A traced unit test states its requirement in the EARS template' },
    schema: [],
    messages: {
      missing: 'This test proves a plan case: state the requirement directly above it (or above the describe with the ID): `// Requirement (draft): REQ-…: When …, the … shall ….` (.agents/skills/unit-tests/references/standard.md §5).',
      shape: 'Write the requirement in the EARS template: `Requirement: [REQ-…: ][When|While|If|Where …, ]the <system> shall <response>.`',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    const checked = new Set()
    return {
      CallExpression(node) {
        const kind = vitestKind(node)
        if (!kind) return
        // A traced describe is checked once, as its own carrier; a test through its carrier.
        const carrier = tracingCall(sourceCode, node)
        if (carrier !== node && kind !== 'test') return
        if (!carrier || checked.has(carrier)) return
        checked.add(carrier)
        const statement = requirementStatement(commentBlockAbove(sourceCode, statementOf(carrier)))
        if (statement === null) context.report({ node: carrier.arguments[0], messageId: 'missing' })
        else if (!EARS.test(statement)) context.report({ node: carrier.arguments[0], messageId: 'shape' })
      },
    }
  },
}
