// Syntax checks for E2E annotations and review signals from test bodies.

export const REQUIREMENT = /^(?![^\n]*\b[Ss][Hh][Aa][Ll][Ll]\b[^\n]*\b[Ss][Hh][Aa][Ll][Ll]\b)REQ-[\w.-]+: (?:(?:When|While|Where) .+?, the |If .+?, then the |The )[^\n,]+? shall \S.*\.$/

const modifiers = new Set(['skip', 'fixme', 'fail', 'only', 'slow'])
const functions = new Set(['ArrowFunctionExpression', 'FunctionExpression'])
const memberName = (node) => node?.type === 'MemberExpression' && !node.computed ? node.property.name : undefined
const calledName = (node) => node.callee?.type === 'Identifier' ? node.callee.name : memberName(node.callee)
const property = (node, name) => node?.type === 'ObjectExpression'
  ? node.properties.find((entry) => entry.type === 'Property' && !entry.computed && (entry.key.name ?? entry.key.value) === name)?.value
  : undefined
const isExpect = /^expect(?:\.soft|\.poll)?\(/
const actions = new Set(['click', 'dblclick', 'fill', 'press', 'dragTo', 'hover', 'check', 'uncheck', 'selectOption', 'type'])

export const isIssueUrl = (value) => typeof value === 'string' && /^https?:\/\/[^\s/]+\/[^\s]+$/.test(value)
export function issueTrace(node) {
  const annotation = property(node.arguments[1], 'annotation')
  const entries = annotation?.type === 'ArrayExpression' ? annotation.elements : [annotation]
  return entries.some((entry) =>
    property(entry, 'type')?.value === 'issue' && isIssueUrl(property(entry, 'description')?.value))
}

export function issueTracedSpec(program, source) {
  const bindings = new Set(['test'])
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration') continue
    for (const specifier of statement.specifiers) {
      if (specifier.imported?.name === 'test') bindings.add(specifier.local.name)
    }
  }
  const tests = []
  const visit = (node) => {
    if (node.type === 'CallExpression') {
      const { callee, arguments: args } = node
      const binding = callee.type === 'Identifier' ? callee.name
        : modifiers.has(memberName(callee)) ? callee.object.name : undefined
      if (bindings.has(binding) && args.length >= 2 && functions.has(args.at(-1).type)) tests.push(node)
    }
    for (const key of source.visitorKeys[node.type] ?? []) {
      for (const child of Array.isArray(node[key]) ? node[key] : [node[key]]) {
        if (child?.type) visit(child)
      }
    }
  }
  visit(program)
  return tests.length > 0 && tests.every(issueTrace)
}

function testRule(messages, check) {
  return {
    meta: { type: 'suggestion', schema: [], messages },
    create(context) {
      if (!context.filename.endsWith('.spec.ts')) return {}
      const source = context.sourceCode
      const bindings = new Set(['test'])
      return {
        ImportDeclaration(node) {
          for (const specifier of node.specifiers) {
            if (specifier.imported?.name === 'test') bindings.add(specifier.local.name)
          }
        },
        CallExpression(node) {
          const { callee, arguments: args } = node
          const binding = callee.type === 'Identifier' ? callee.name
            : modifiers.has(memberName(callee)) ? callee.object.name : undefined
          if (!bindings.has(binding) || args.length < 2 || !functions.has(args.at(-1).type)) return
          check(node, source, (location, messageId) => context.report({ node: location, messageId }))
        },
      }
    },
  }
}

function bodyRule(message, check) {
  return testRule({ smell: message }, (test, source, report) => {
    const body = test.arguments.at(-1).body
    const nodes = []
    const visit = (node) => {
      nodes.push(node)
      for (const key of source.visitorKeys[node.type] ?? []) {
        const children = Array.isArray(node[key]) ? node[key] : [node[key]]
        for (const child of children) {
          if (child?.type) visit(child)
        }
      }
    }
    visit(body)
    const calls = nodes.filter((node) => node.type === 'CallExpression')
    const assertions = calls.filter((node) => /^to[A-Z]/.test(calledName(node) ?? '') && isExpect.test(source.getText(node)))
    const suspect = check({ test, source, calls, assertions, nodes })
    if (suspect) report(suspect, 'smell')
  })
}

function rethrows(body) {
  return body?.type === 'BlockStatement' && body.body.at(-1)?.type === 'ThrowStatement'
}

function scenarioAnnotations(metadata, source) {
  if (metadata?.type !== 'MemberExpression' || metadata.computed || metadata.object.type !== 'Identifier') return [metadata]
  const scope = source.getScope(metadata)
  const iteration = scope.references.find((reference) => reference.identifier === metadata.object)?.resolved?.defs[0]?.node
  const loop = iteration?.parent?.parent
  if (loop?.type !== 'ForOfStatement' || loop.right.type !== 'Identifier') return [metadata]
  const table = source.getScope(loop).references.find((reference) => reference.identifier === loop.right)?.resolved?.defs[0]?.node
  if (table?.init?.type !== 'ArrayExpression') return [metadata]
  return table.init.elements.map((scenario) => property(scenario, metadata.property.name))
}

export default {
  requirement: testRule({
    missing: 'Add an EARS-style requirement annotation to the test.',
    template: 'Use a single “shall” in an EARS statement, such as “REQ-<id>: The <system> shall <response>.”',
  }, (test, source, report) => {
    const metadata = property(test.arguments[1], 'annotation')
    for (const annotation of scenarioAnnotations(metadata, source)) {
      const entries = annotation?.type === 'ArrayExpression' ? annotation.elements : [annotation]
      const requirements = entries.filter((entry) => property(entry, 'type')?.value === 'requirement')
      if (requirements.length === 0) report(annotation ?? test.arguments[0], 'missing')
      for (const entry of requirements) {
        const description = property(entry, 'description')
        const text = description?.type === 'TemplateLiteral' && description.expressions.length === 0
          ? description.quasis[0].value.cooked : description?.value
        if (typeof text !== 'string' || !REQUIREMENT.test(text)) report(entry, 'template')
      }
    }
  }),

  'negative-first': bodyRule('Check a positive signal before the first negative assertion.', ({ assertions, source }) => {
    const first = assertions[0]
    if (first && /\)\.not\.|\.toHaveCount\(\s*0(?:\s*[,)]|$)/.test(source.getText(first))) return first
  }),

  'swallowed-failure': bodyRule('A catch can swallow a condition that should fail this test.', ({ nodes, calls }) =>
    nodes.find((node) => node.type === 'CatchClause' && !rethrows(node.body))
      ?? calls.find((node) => calledName(node) === 'catch' && !rethrows(node.arguments[0]?.body))),

  'assertion-free-body': bodyRule('Keep the objective assertion in the test body.', ({ assertions, test }) =>
    assertions.length === 0 ? test.arguments[0] : undefined),

  'self-fulfilling-assertion': bodyRule('The final assertion reads a value this test set through the harness.', ({ assertions, calls, source }) => {
    const last = assertions.at(-1)
    if (!last) return
    const reads = [...source.getText(last).matchAll(/__cateE2E\.(?:get|read)(\w+)\s*\(/g)]
    if (reads.some(([, field]) => calls.some((node) =>
      node.range[0] < last.range[0] && source.getText(node.callee).endsWith(`__cateE2E.set${field}`)))) return last
  }),

  'killed-not-quit': bodyRule('Confirm the first process quits cleanly before testing restart behavior.', ({ test, calls, source }) => {
    if (!/\b(?:restart|relaunch|quit|reopen)\b/i.test(source.getText(test.arguments[0]))) return
    return calls.find((node) => ['kill', 'closeApp'].includes(calledName(node)) &&
      calls.some((later) => later.range[0] > node.range[0] && /^(?:launch|restart|relaunch)/i.test(calledName(later) ?? '')))
  }),

  'long-journey-without-steps': bodyRule('Group a journey of five or more UI actions into named test steps.', ({ calls, test }) => {
    if (!calls.some((node) => calledName(node) === 'step') &&
        calls.filter((node) => actions.has(calledName(node))).length >= 5) return test.arguments[0]
  }),
}
