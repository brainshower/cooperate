// =============================================================================
// unit/purpose-header — a unit test file says what it covers and where its cases come from.
//
// The standard (.agents/skills/unit-tests/references/standard.md §4): a `//` block before the code,
//   // <Subject> — <one-line scope>
//   // Test Plan: <plan-key> §<section>        (any test from a plan case, by its title or a
//                                            `// Covers:` line; `Test Plans:` for several)
//   // NO-TRACE: <reason>                       (any test with no plan case)
// Tool directives (`// @vitest-environment …`, `// eslint-…`) may come first. Whether a
// plan key exists is checked by the status script, which can read the plans.
// =============================================================================

import { PLAN_LINE_SHAPE as PLAN_SHAPE, headerLines, tracingCall, vitestKind } from './unit-test-calls.mjs'

const FIELD = /^[A-Z][\w -]*(?: \([a-z]+\))?:/
const PLAN_LINE = /^Test Plans?\b/
const NO_TRACE = /^NO-TRACE:/

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'Unit test files start with a subject line and their Test Plan or NO-TRACE line' },
    schema: [],
    messages: {
      missing: 'Start the file with a `//` header: `// <Subject> — <scope>`, then `// Test Plan: <key> §<section>` and/or `// NO-TRACE: <reason>` (.agents/skills/unit-tests/references/standard.md §4).',
      subject: 'The header\'s first line names the subject and scope: `// <Subject> — <one-line scope>`.',
      plan: 'A test here carries a case ID: add `// Test Plan: <plan-key> §<section>` to the header.',
      planShape: 'Write the plan line as `Test Plan: <plan-key> §<section>` (several: `Test Plans: <key> §<s>, <key> §<s>`); keys are in the private profile\'s lookup.',
      noTrace: 'A test here has no case ID: add `// NO-TRACE: <why it has no plan case>` to the header.',
      noTraceShape: 'Give the NO-TRACE line its reason.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    let traced = false
    let untraced = false
    return {
      CallExpression(node) {
        const kind = vitestKind(node)
        if (!kind) return
        const carrier = tracingCall(sourceCode, node)
        if (carrier === node) traced = true
        else if (kind === 'test' && !carrier) untraced = true
      },
      'Program:exit'() {
        const lines = headerLines(sourceCode)
        const at = { loc: { line: 1, column: 0 } }
        if (lines.length === 0) return context.report({ ...at, messageId: 'missing' })
        if (FIELD.test(lines[0]) || !/\s—\s\S/.test(lines[0])) context.report({ ...at, messageId: 'subject' })
        const plan = lines.find((line) => PLAN_LINE.test(line))
        const noTrace = lines.find((line) => NO_TRACE.test(line))
        if (plan && !PLAN_SHAPE.test(plan)) context.report({ ...at, messageId: 'planShape' })
        else if (traced && !plan) context.report({ ...at, messageId: 'plan' })
        if (noTrace && !/^NO-TRACE:\s*\S/.test(noTrace)) context.report({ ...at, messageId: 'noTraceShape' })
        else if (untraced && !noTrace) context.report({ ...at, messageId: 'noTrace' })
      },
    }
  },
}
