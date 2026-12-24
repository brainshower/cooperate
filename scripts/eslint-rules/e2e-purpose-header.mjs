// =============================================================================
// e2e/purpose-header — every E2E spec says what it proves, before any code.
//
// The standard (.agents/skills/e2e-tests/references/standard.md §1): a spec starts with a
// `//` block naming the feature, its Phase and REQ ids, and the Test Plan key:
//
//   // <Feature> — <scope> — Phase <id> (REQ-<ids>)
//   // Test Plan: <plan-key> §<section>
//
// ("Test Plans:" with several keys, comma-separated, for a file that spans phases)
//
// A feature whose Plan has no REQ ids (a smaller feature's Plan.md) cites its Plan
// sections in their place: "Phase <id> (Plan §3 Voice, §7.2)".
//
// or, for a file that proves no phase requirement, a `// NO-TRACE: <why>` line.
// Only `*.spec.ts` files are checked (fixtures have no header requirement).
// =============================================================================

import { issueTracedSpec } from './e2e-test-body.mjs'

export default {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: { description: 'E2E specs start with a header naming Phase, REQ ids (or Plan sections) and Test Plan (or NO-TRACE)' },
    schema: [],
    messages: {
      missing: 'Start the spec with a `//` header block: "<Feature> — <scope> — Phase <id> (REQ-… or Plan §…)" and "Test Plan: <key> §<section>", or a "NO-TRACE: <why>" line. See .agents/skills/e2e-tests/references/standard.md §1.',
      order: 'Put the Phase and REQ or Plan fields before the Test Plan field, then add free prose.',
      incomplete: 'The header block is missing {{fields}}. See .agents/skills/e2e-tests/references/standard.md §1.',
    },
  },
  create(context) {
    const filename = context.filename ?? context.getFilename()
    if (!filename.endsWith('.spec.ts')) return {}
    return {
      Program(program) {
        const source = context.sourceCode ?? context.getSourceCode()
        const firstToken = source.getFirstToken(program)
        const limit = firstToken ? firstToken.range[0] : Infinity
        const header = source.getAllComments().filter(c => c.type === 'Line' && c.range[1] <= limit)
        const loc = { line: 1, column: 0 }
        if (header.length === 0) { context.report({ loc, messageId: 'missing' }); return }
        const text = header.map(c => c.value).join('\n')
        if (/^\s*NO-TRACE:\s*\S/m.test(text)) return
        const lines = text.split('\n')
        const purpose = lines.findIndex((line) => /\bPhase\b/.test(line) && /\bREQ-\d|\bPlan §\s?\d/.test(line))
        const citation = lines.findIndex((line) => /^\s*Test Plans?:/.test(line))
        let planField = lines[citation]?.replace(/^\s*Test Plans?:\s*/, '').trim() ?? ''
        for (let index = citation + 1; /[,;]$/.test(planField) && index < lines.length; index++) {
          const continuation = lines[index].trim()
          if (!/^(?:and\s+)?(?:[^,;]+?\.md\b|[a-z0-9][a-z0-9.-]*\s+§|§)/.test(continuation)) break
          planField += ' ' + continuation
        }
        const validCitation = /^[a-z0-9][a-z0-9.-]*(?:\s+§|$)/.test(planField) && !/\.md\b/i.test(planField)
        const missing = [
          [/\bPhase\b/, 'the Phase'],
          [/\bREQ-\d|\bPlan §\s?\d/, 'the REQ ids (or Plan sections)'],
        ].filter(([pattern]) => !pattern.test(text)).map(([, field]) => field)
        const contributor = citation < 0 && issueTracedSpec(program, source)
        if (!validCitation && !contributor) missing.push('a Test Plan key')
        if (missing.length > 0) context.report({ loc, messageId: 'incomplete', data: { fields: missing.join(', ') } })
        else if (!contributor && (purpose < 0 || purpose > citation)) {
          const ordered = purpose >= 0 && header.slice(citation, purpose + 1)
            .every((comment, index) => index === 0 || comment.loc.start.line === header[citation + index - 1].loc.end.line + 1)
          context.report({
            loc, messageId: 'order',
            ...(ordered ? { fix: (fixer) => {
              const first = header[citation].range[0]
              const last = header[purpose]
              const beforePurpose = source.text.slice(first, last.range[0])
              const newline = beforePurpose.includes('\r\n') ? '\r\n' : '\n'
              return fixer.replaceTextRange([first, last.range[1]], source.getText(last) + newline + beforePurpose.trimEnd())
            } } : {}),
          })
        }
      },
    }
  },
}
