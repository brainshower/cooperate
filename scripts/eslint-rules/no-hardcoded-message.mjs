// =============================================================================
// no-hardcoded-message — main-process, shared and CLI text that a person, an
// agent or an extension reads comes from the i18n resources, so it can be
// translated later.
//
// The renderer's JSX text is covered by `i18next/no-literal-string`. Outside
// JSX that rule would flag every string, so this one looks only where a
// message is made:
//   - an argument of an error (`new SourceError(code, '…')`, `Error('…')`) or
//     of a refusal helper (`refusal`, `fail`, `bad`, …);
//   - the value of a message-like property or variable (`message:`, `issue:`,
//     `problem:`, `displayName:`, `const reason = …`);
//   - an item pushed onto a list of messages (`problems.push('…')`).
// Inside those it follows `+`, template literals, `?:`, `||`/`??` and
// `[…].join()`. Text counts as a message when it has two words (or, for a
// title, label or name, one capitalised word); codes such as 'bad-args' don't.
//
// Text from `t()`, `englishText()`, `englishT()` or `cliText()` is never a
// literal here, so it passes. Log lines and the agent's tool-schema
// descriptions are not checked. A deliberate exception is a line-level
// disable that says why.
// =============================================================================

const ERROR_CALLEE = /Error$/
const MESSAGE_CALLS = new Set(['refusal', 'fail', 'bad', 'wrong', 'badPlan', 'noShape', 'problem', 'refuse', 'unreadable', 'reject'])
const MESSAGE_NAMES = /^(message|messages|issue|problem|reason|error|summary|detail|hint|meaning|content|note|notice|line|text)$/
const NAME_NAMES = /^(title|label|displayName)$/
const LIST_NAMES = /(problems?|messages?|removed|notes|lines|issues|reasons)$/i

const TWO_WORDS = /[A-Za-z]{2,}\S*\s+\S*[A-Za-z]/
const CAPITALISED = /\b[A-Z][a-z]+/

function propertyName(key) {
  if (!key) return undefined
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  return undefined
}

/** String literals and template literals that make up `node`'s text. */
function textParts(node, out = []) {
  if (!node) return out
  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'string') out.push({ node, text: node.value })
      break
    case 'TemplateLiteral':
      out.push({ node, text: node.quasis.map((quasi) => quasi.value.cooked ?? '').join('x') })
      break
    case 'BinaryExpression':
      if (node.operator === '+') { textParts(node.left, out); textParts(node.right, out) }
      break
    case 'ConditionalExpression':
      textParts(node.consequent, out); textParts(node.alternate, out)
      break
    case 'LogicalExpression':
      textParts(node.left, out); textParts(node.right, out)
      break
    case 'ArrayExpression':
      for (const element of node.elements) textParts(element, out)
      break
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      textParts(node.expression, out)
      break
    case 'CallExpression':
      // `[…].join(' ')`, `a.concat(…)`: the parts are still the message.
      if (node.callee.type === 'MemberExpression' && ['join', 'concat'].includes(propertyName(node.callee.property))) {
        textParts(node.callee.object, out)
        if (propertyName(node.callee.property) === 'concat') for (const arg of node.arguments) textParts(arg, out)
      }
      break
    default:
      break
  }
  return out
}

function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name
  if (callee.type === 'MemberExpression') return propertyName(callee.property)
  return undefined
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow hardcoded user-visible messages in main-process, shared and CLI code' },
    schema: [],
    messages: {
      hardcoded: 'Hardcoded message "{{text}}". Put it in an i18n resource (src/shared/i18n) and use t, englishText, englishT or cliText.',
    },
  },
  create(context) {
    const reported = new Set()
    const check = (expression, nameLike = false) => {
      for (const { node, text } of textParts(expression)) {
        if (reported.has(node)) continue
        if (!(TWO_WORDS.test(text) || (nameLike && CAPITALISED.test(text)))) continue
        reported.add(node)
        context.report({ node, messageId: 'hardcoded', data: { text: text.length > 60 ? text.slice(0, 57) + '…' : text } })
      }
    }
    const checkArguments = (node) => { for (const arg of node.arguments) check(arg) }
    return {
      NewExpression(node) {
        if (ERROR_CALLEE.test(calleeName(node.callee) ?? '')) checkArguments(node)
      },
      CallExpression(node) {
        const name = calleeName(node.callee)
        if (!name) return
        if (node.callee.type === 'Identifier' && (ERROR_CALLEE.test(name) || MESSAGE_CALLS.has(name))) checkArguments(node)
        else if (name === 'push' && node.callee.type === 'MemberExpression') {
          const target = node.callee.object
          const listName = target.type === 'Identifier' ? target.name : target.type === 'MemberExpression' ? propertyName(target.property) : undefined
          if (listName && LIST_NAMES.test(listName)) checkArguments(node)
        }
      },
      Property(node) {
        const name = propertyName(node.key)
        if (!name || node.parent?.type !== 'ObjectExpression') return
        if (MESSAGE_NAMES.test(name)) check(node.value)
        else if (NAME_NAMES.test(name)) check(node.value, true)
      },
      VariableDeclarator(node) {
        if (node.id.type === 'Identifier' && MESSAGE_NAMES.test(node.id.name)) check(node.init)
      },
      AssignmentExpression(node) {
        const name = node.left.type === 'Identifier' ? node.left.name : node.left.type === 'MemberExpression' ? propertyName(node.left.property) : undefined
        if (name && MESSAGE_NAMES.test(name)) check(node.right)
      },
    }
  },
}
