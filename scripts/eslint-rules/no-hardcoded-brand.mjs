// =============================================================================
// no-hardcoded-brand — the product name must come from the brand registry.
//
// Flags the registry's `name` and every one of its `formerNames` (whole word,
// case-sensitive) typed into a string literal, a template literal, or JSX
// text. Sentences belong in the English resources with `{{appName}}`; bare
// values read `BRAND` from src/shared/brand.
//
// With `renamedNames: true` it also flags every renamed name of Requirements
// §7.1 (folders, command, env prefix, schemes, …) in its old and new spelling,
// matched as a whole token by scripts/brandNameMatcher.mjs. Those values are
// read from BRAND.pinned instead.
//
// `allow` lists regular expressions for text that legitimately contains a
// name; each entry in the config says why. Allowed matches are removed before
// the text is checked.
// =============================================================================

import { readFileSync } from 'node:fs'
import { findRenamedName, renamedNamePatterns } from '../brandNameMatcher.mjs'

const { name, formerNames = [] } = JSON.parse(readFileSync(new URL('../../resources/brand/brand.json', import.meta.url), 'utf8'))
// Former names stay forbidden so an old name cannot creep back as a literal.
const NAMES = [name, ...formerNames].map((word) => ({
  word,
  pattern: new RegExp(`(?<![\\w])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`),
}))

let cachedRenamed = null
const renamedPatterns = () => (cachedRenamed ??= renamedNamePatterns())

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow the hardcoded product name outside the brand registry' },
    schema: [
      {
        type: 'object',
        properties: {
          allow: { type: 'array', items: { type: 'string' } },
          renamedNames: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      hardcoded:
        'Hardcoded product name "{{name}}". Use {{appName}} in an i18n resource, or BRAND from src/shared/brand.',
      renamed:
        'Spelled-out renamed name "{{name}}". Read it from BRAND.pinned.{{key}} (src/shared/brand), or use an i18n placeholder.',
    },
  },
  create(context) {
    const allow = (context.options[0]?.allow ?? []).map((source) => new RegExp(source, 'g'))
    const renamed = context.options[0]?.renamedNames ? renamedPatterns() : []
    const check = (node, text) => {
      if (typeof text !== 'string') return
      const remaining = allow.reduce((value, pattern) => value.replace(pattern, ''), text)
      const found = NAMES.find(({ word, pattern }) => text.includes(word) && pattern.test(remaining))
      if (found) { context.report({ node, messageId: 'hardcoded', data: { name: found.word } }); return }
      const spelled = renamed.length ? findRenamedName(remaining, renamed) : null
      if (spelled) context.report({ node, messageId: 'renamed', data: { name: spelled.word, key: spelled.key } })
    }
    // Module paths name source files, which keep their names (Requirements §3.2).
    const isModulePath = (node) => ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.parent?.type) && node.parent.source === node
    return {
      Literal: (node) => { if (!isModulePath(node)) check(node, node.value) },
      TemplateElement: (node) => check(node, node.value.cooked ?? node.value.raw),
      JSXText: (node) => check(node, node.value),
    }
  },
}
