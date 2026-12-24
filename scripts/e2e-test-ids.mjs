#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { applyEdits, specFiles } from './e2e-codemod.mjs'

const APP_ROOT = path.resolve(import.meta.dirname, '..')
const HELP = 'verifyConvertedTestId'
const actions = new Set(['click', 'dblclick', 'check', 'uncheck', 'hover', 'fill', 'focus', 'press', 'selectOption', 'type'])
// Decision 4 clarification: existing getBy* locators stay as-is — the codemod skips them silently.
const manualMethods = new Set(['waitForSelector', '$', '$$'])
function jsQuoter(tree) {
  let balance = 0
  const visit = (node) => {
    if (ts.isStringLiteral(node) && !ts.isJsxAttribute(node.parent)) {
      balance += tree.text[node.getStart(tree)] === '"' ? 1 : -1
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (balance > 0) return JSON.stringify
  return (value) => "'" + value.replace(/['\\]/g, '\\$&').replaceAll('\n', '\\n').replaceAll('\r', '\\r') + "'"
}

function safeReference(node) {
  return ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) && safeReference(node.expression)
}

function dynamicAttributes(node, tree) {
  const dynamic = new Map()
  for (const property of node.attributes.properties) {
    if (!ts.isJsxAttribute(property) || !property.initializer || !ts.isJsxExpression(property.initializer)) continue
    const expression = property.initializer.expression
    if (expression && safeReference(expression)) dynamic.set(property.name.getText(tree), expression.getText(tree))
  }
  return dynamic
}

function dynamicSelector(node) {
  if (!ts.isTemplateExpression(node) || node.templateSpans.length !== 1) return null
  const head = node.head.text.match(/^\[(data-[\w-]+)=(["'])$/)
  const span = node.templateSpans[0]
  if (!head || span.literal.text !== head[2] + ']' || !safeReference(span.expression)) return null
  return { attribute: head[1], variable: span.expression.getText() }
}

function attributes(node, tree) {
  const attrs = new Map()
  for (const property of node.attributes.properties) {
    if (!ts.isJsxAttribute(property)) continue
    const init = property.initializer
    const guardedId = property.name.getText(tree) === 'data-testid' && init && ts.isJsxExpression(init) && init.expression && ts.isConditionalExpression(init.expression) && ts.isStringLiteralLike(init.expression.whenTrue) ? init.expression.whenTrue.text : undefined
    const value = guardedId ?? (!init ? true : ts.isStringLiteral(init) ? init.text
      : ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression) ? init.expression.text
      : null)
    attrs.set(property.name.getText(tree), value)
  }
  return attrs
}

function testIdValues(node) {
  if (!node) return []
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return testIdValues(node.expression)
  if (ts.isConditionalExpression(node)) return [...testIdValues(node.whenTrue), ...testIdValues(node.whenFalse)]
  if (ts.isStringLiteralLike(node)) return [{ id: node.text }]
  const prefix = ts.isTemplateExpression(node) ? node.head.text
    : ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken && ts.isStringLiteralLike(node.left)
      ? node.left.text : undefined
  return prefix?.endsWith('-') ? [{ prefix }] : []
}

function appElements(files, includeComponents = false) {
  const elements = []
  for (const [file, source] of files) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    let quote
    const visit = (node, parent) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node
        const tag = open.tagName.getText(tree)
        const component = !/^[a-z][a-z0-9-]*$/.test(tag)
        const text = ts.isJsxElement(node) && node.children.every(ts.isJsxText)
          ? node.children.map((child) => child.getText(tree)).join('').replace(/\s+/g, ' ').trim()
          : ''
        const location = tree.getLineAndCharacterOfPosition(open.getStart(tree))
        const testId = open.attributes.properties.find((property) => ts.isJsxAttribute(property) && property.name.getText(tree) === 'data-testid')
        const owner = { file, tag, parent, text, line: location.line + 1, column: location.character + 1, attrs: attributes(open, tree), dynamic: dynamicAttributes(open, tree), at: open.attributes.end, quote: (value) => (quote ??= jsQuoter(tree))(value), testIds: testIdValues(testId?.initializer) }
        if (!component || includeComponents) elements.push(owner)
        if (ts.isJsxElement(node)) for (const child of node.children) visit(child, component ? undefined : owner)
        return
      }
      ts.forEachChild(node, (child) => visit(child, parent))
    }
    visit(tree, undefined)
  }
  return elements
}

function cssParts(selector) {
  const pieces = []
  let rest = selector.trim()
  let direct = false
  while (rest) {
    const simple = rest.match(/^([a-z][a-z0-9-]*)?((?:\.[\w-]+|\[[\w:-]+(?:=(?:"[^"]*"|'[^']*'))?\])*)/)
    if (!simple?.[0]) return null
    const constraints = [...simple[2].matchAll(/\.([\w-]+)|\[([\w:-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]/g)]
    pieces.push({ tag: simple[1], direct, constraints })
    rest = rest.slice(simple[0].length)
    if (!rest) return pieces
    const combinator = rest.match(/^\s*>\s*|^\s+/)
    if (!combinator || combinator[0].length === rest.length) return null
    direct = combinator[0].includes('>')
    rest = rest.slice(combinator[0].length)
  }
  return null
}

function matches(element, parts, index = parts.length - 1) {
  const part = parts[index]
  if (part.tag && element.tag !== part.tag) return false
  for (const [, className, attribute, double, single] of part.constraints) {
    if (className) {
      if (!String(element.attrs.get('className') ?? '').split(/\s+/).includes(className)) return false
    } else {
      const value = double ?? single
      if (!element.attrs.has(attribute)) return false
      if (value !== undefined ? element.attrs.get(attribute) !== value : element.attrs.get(attribute) === null && !element.dynamic.has(attribute)) return false
    }
  }
  if (index === 0) return true
  for (let parent = element.parent; parent; parent = parent.parent) {
    if (matches(parent, parts, index - 1)) return true
    if (part.direct) break
  }
  return false
}

const semanticId = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const implicitRoles = {
  button: 'button', textarea: 'textbox', select: 'combobox', summary: 'button', option: 'option',
  dialog: 'dialog', ul: 'list', ol: 'list', li: 'listitem', nav: 'navigation',
  main: 'main', table: 'table', tr: 'row', td: 'cell', th: 'columnheader', progress: 'progressbar',
}
function roleOf(element) {
  if (element.attrs.has('role')) return element.attrs.get('role')
  if (element.tag === 'a' && element.attrs.has('href')) return 'link'
  if (element.tag === 'input') {
    const type = element.attrs.get('type') ?? 'text'
    if (type === 'checkbox' || type === 'radio') return type
    if (['button', 'submit', 'reset'].includes(type)) return 'button'
    if (['text', 'email', 'tel', 'url'].includes(type)) return 'textbox'
  }
  if (/^h[1-6]$/.test(element.tag)) return 'heading'
  return implicitRoles[element.tag]
}

function roleCandidates(args, elements) {
  const [role, options] = args
  if (!role || !ts.isStringLiteralLike(role) || args.length > 2 || options && !ts.isObjectLiteralExpression(options)) return null
  let name
  let exact = false
  for (const node of options?.properties ?? []) {
    if (!ts.isPropertyAssignment(node)) return null
    const key = node.name.getText().replace(/['"]/g, '')
    if (key === 'name' && ts.isStringLiteralLike(node.initializer)) name = node.initializer.text
    else if (key === 'exact' && [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.initializer.kind)) exact = node.initializer.kind === ts.SyntaxKind.TrueKeyword
    else return null
  }
  const candidates = elements.filter((element) => {
    if (roleOf(element) !== role.text) return false
    if (name === undefined) return true
    if (element.attrs.has('aria-labelledby') || element.attrs.get('aria-label') === null) return false
    const accessibleName = element.attrs.get('aria-label') ?? element.attrs.get('title') ?? element.text
    if (typeof accessibleName !== 'string') return false
    return exact ? accessibleName === name : accessibleName.toLowerCase().includes(name.toLowerCase())
  })
  return { candidates, id: semanticId([role.text, name].filter(Boolean).join('-')) }
}

function proposedId(part) {
  const data = part.constraints.find(([, , attribute]) => attribute?.startsWith('data-'))
  if (data) {
    const [, , attribute, double, single] = data
    const value = double ?? single
    return attribute.slice(5) + (value === undefined ? '' : '-' + value)
  }
  const semantic = part.constraints.find(([, , attribute]) => ['aria-label', 'id', 'name'].includes(attribute))
  if (semantic) return semanticId([part.tag, semantic[3] ?? semantic[4]].filter(Boolean).join('-'))
  const className = part.constraints.find(([, name]) => name)?.[1]
  return className ?? part.tag
}

function helperPath(file) {
  const relative = path.posix.relative(path.posix.dirname(file), 'e2e/fixtures/test-id-equivalence')
  return relative.startsWith('.') ? relative : './' + relative
}

export function convertTestIds(specs, app, { cleanup = false } = {}) {
  const elements = appElements(app)
  const currentIds = new Map(elements.filter((element) => typeof element.attrs.get('data-testid') === 'string')
    .map((element) => [element.attrs.get('data-testid'), element]))
  const editsByApp = new Map()
  const assigned = new Map()
  const remaining = []
  const merges = []
  const specOutput = new Map()
  let changed = 0
  for (const [file, source] of specs) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const quote = jsQuoter(tree)
    const edits = []
    const sourceOf = (node) => {
      const start = node.getStart(tree)
      const nested = edits.filter((edit) => edit.range[0] >= start && edit.range[1] <= node.end)
      for (const entry of nested) edits.splice(edits.indexOf(entry), 1)
      return applyEdits(node.getText(tree), nested.map(({ range, text }) => ({ range: range.map((offset) => offset - start), text })))
    }
    const rewrite = (node, text) => {
      edits.push({ range: [node.getStart(tree), node.end], text })
      changed++
    }
    const includesHelper = tree.statements.some((node) => ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === helperPath(file))
    const report = (node, message) => remaining.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, message })
    const visit = (node) => {
      ts.forEachChild(node, visit)
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      if (cleanup && ts.isIdentifier(callee) && callee.text === HELP && (node.arguments.length === 4 || node.arguments.length === 5)) {
        const [scope, id] = node.arguments
        rewrite(node, `${sourceOf(scope)}.getByTestId(${id.getText(tree)})`)
        return
      }
      if (cleanup || !ts.isPropertyAccessExpression(callee)) return
      const method = callee.name.text
      const arg = node.arguments[0]
      // Decision 4 clarification: existing getBy* locators stay as-is — skip them silently
      // (not reported, not converted). Only raw selectors (locator, actions) are converted.
      if (method.startsWith('getBy')) return
      if (manualMethods.has(method)) {
        report(node, `Map ${method} manually to a unique app test ID`)
        return
      }
      const roleCall = method === 'getByRole'
      const locatorCall = method === 'locator'
      const actionCall = actions.has(method) && /\b(?:page|frame|mainWindow)$/.test(callee.expression.getText(tree))
      if ((!roleCall && !locatorCall && !actionCall) || !arg) return
      const dynamic = locatorCall ? dynamicSelector(arg) : null
      const literal = ts.isStringLiteralLike(arg)
      if (!literal && !dynamic) {
        report(node, 'Map the dynamic selector manually')
        return
      }
      const parts = roleCall || dynamic ? null : cssParts(arg.text)
      const role = roleCall ? roleCandidates(node.arguments, elements) : null
      if (!parts && !role && !dynamic) {
        report(node, `Map unsupported ${roleCall ? 'role' : 'CSS'} selector manually: ${arg.text}`)
        return
      }
      const selector = roleCall ? `getByRole(${node.arguments.map((argument) => argument.getText(tree)).join(', ')})`
        : dynamic ? arg.getText(tree) : arg.text
      const candidates = dynamic ? elements.filter((element) => element.dynamic.has(dynamic.attribute))
        : role?.candidates ?? elements.filter((element) => matches(element, parts))
      if (candidates.length !== 1) {
        report(node, `Selector matches ${candidates.length} app elements: ${selector}`)
        return
      }
      const owner = candidates[0]
      const existing = owner.attrs.get('data-testid')
      if (owner.attrs.has('data-testid') && (typeof existing !== 'string' || dynamic)) {
        report(node, 'Owner already has a test ID that needs a manual merge')
        return
      }
      const prefix = dynamic?.attribute.slice(5)
      const logical = dynamic ? `${prefix}-` : null
      const previous = assigned.get(owner)
      if (previous && previous.logical !== logical) {
        report(node, 'This element has both presence and value selectors. Merge its test ID manually.')
        return
      }
      const id = existing ?? previous?.id ?? prefix ?? role?.id ?? proposedId(parts.at(-1))
      if (!id || currentIds.has(id) && currentIds.get(id) !== owner) {
        report(node, `Resolve the test ID collision: ${id ?? selector}`)
        return
      }
      if (existing || assigned.has(owner)) merges.push({ file, selector, id, app: owner.file })
      else {
        assigned.set(owner, { id, logical })
        currentIds.set(id, owner)
        if (!editsByApp.has(owner.file)) editsByApp.set(owner.file, [])
        const presence = parts?.at(-1).constraints.find(([, , name]) => owner.dynamic.has(name))?.[2]
        const value = owner.dynamic.get(dynamic?.attribute ?? presence)
        const identifier = dynamic ? `${owner.quote(logical)} + String(${value})` : owner.quote(id)
        const attribute = value ? `{${value} == null ? undefined : ${identifier}}` : JSON.stringify(id)
        editsByApp.get(owner.file).push({ range: [owner.at, owner.at], text: ` data-testid=${attribute}` })
      }
      const start = node.getStart(tree)
      const line = tree.getLineAndCharacterOfPosition(start).line + (includesHelper ? 1 : 2)
      const old = roleCall ? `scope => scope.${selector}` : dynamic ? selector : quote(arg.text)
      const lookup = dynamic ? `${quote(logical)} + String(${dynamic.variable})` : quote(id)
      const value = `${HELP}(${sourceOf(callee.expression)}, ${lookup}, ${old}, ${quote(`${file}:${line}`)})`
      const text = actionCall ? `${value}.${method}(${node.arguments.slice(1).map(sourceOf).join(', ')})` : value
      rewrite(node, text)
    }
    visit(tree)
    if (!cleanup && edits.length && !includesHelper) {
      const start = tree.statements[0].getStart(tree)
      edits.push({ range: [start, start], text: `import { ${HELP} } from ${quote(helperPath(file))}\n` })
    }
    if (cleanup && edits.length) {
      const metadata = tree.statements.find((node) => ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === helperPath(file))
      if (metadata) {
        const start = metadata.getStart(tree)
        const end = metadata.end + (source[metadata.end] === '\n' ? 1 : 0)
        edits.push({ range: [start, end], text: '' })
      }
    }
    specOutput.set(file, applyEdits(source, edits))
  }
  const appOutput = new Map([...app].map(([file, source]) => [file, applyEdits(source, editsByApp.get(file) ?? [])]))
  return { specs: specOutput, app: appOutput, changed, remaining, merges }
}

export function auditTestIds(specs, app) {
  const declared = new Map()
  const literals = []
  const prefixes = new Map()
  for (const { testIds, file, line } of appElements(app, true)) {
    for (const { id, prefix } of testIds) {
      if (prefix) prefixes.set(prefix, file)
      else {
        declared.set(id, file)
        literals.push({ file, line, id })
      }
    }
  }
  const used = new Set()
  const missing = []
  for (const [file, source] of specs) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        const lookup = ts.isPropertyAccessExpression(callee) && callee.name.text === 'getByTestId' ? node.arguments[0]
          : ts.isIdentifier(callee) && callee.text === HELP ? node.arguments[1] : undefined
        if (lookup && ts.isStringLiteralLike(lookup)) {
          const id = lookup.text
          used.add(id)
          if (!declared.has(id)) {
            const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
            missing.push({ file, line, id })
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  const unused = [...declared].filter(([id]) => !used.has(id)).map(([id, file]) => ({ file, id }))
  const prefixCollisions = literals.flatMap((literal) => [...prefixes]
    .filter(([prefix]) => literal.id.startsWith(prefix))
    .map(([prefix, owner]) => ({ prefix, owner, ...literal })))
  return { missing, unused, prefixCollisions }
}

export function listTestIdSources(dir = 'src') {
  return readdirSync(path.join(APP_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return listTestIdSources(file)
    return entry.isFile() && /\.tsx$/.test(file) && !/\.(?:test|itest|spec)\.tsx$/.test(file) ? [file] : []
  })
}

export function applyTestIdTargets(app, targets) {
  const elements = appElements(app, true)
  const edits = new Map()
  const assigned = new Map()
  for (const { file, line, column, id, condition, attribute, value } of targets) {
    if (!/^[a-z0-9][\w-]*$/.test(id)) throw new Error(`Invalid test ID: ${id}`)
    const owners = elements.filter((element) => element.file === file && element.line === line && (!column || element.column === column))
    if (owners.length !== 1) throw new Error(`${file}:${line} resolves to ${owners.length} elements`)
    const [owner] = owners
    const existing = owner.attrs.get('data-testid') ?? assigned.get(owner)
    if (existing === id) continue
    if (owner.attrs.has('data-testid') || existing) throw new Error(`${file}:${line} already has a different test ID`)
    assigned.set(owner, id)
    if (!edits.has(file)) edits.set(file, [])
    if (condition && !/^!?[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(condition)) throw new Error(`Invalid test ID guard: ${condition}`)
    const reference = attribute && owner.dynamic.get(attribute)
    if (attribute && (!reference || typeof value !== 'string')) throw new Error(`No safe dynamic value for ${file}:${line} ${attribute}`)
    const guard = reference ? `String(${reference}) === ${owner.quote(value)}` : condition
    const expression = guard ? `{${guard} ? ${owner.quote(id)} : undefined}` : JSON.stringify(id)
    edits.get(file).push({ range: [owner.at, owner.at], text: ` data-testid=${expression}` })
  }
  return { changed: assigned.size, app: new Map([...app].map(([file, source]) => [file, applyEdits(source, edits.get(file) ?? [])])) }
}

function main(args) {
  const dryRun = args.includes('--dry-run')
  const cleanup = args.includes('--cleanup')
  const targetIndex = args.indexOf('--targets')
  if (targetIndex >= 0) {
    const targetFile = args[targetIndex + 1]
    if (!targetFile) throw new Error('--targets needs a JSON file listing reviewed JSX owners')
    const allowed = new Set(listTestIdSources())
    const targets = JSON.parse(readFileSync(targetFile, 'utf8'))
    const inputs = new Map([...new Set(targets.map((target) => target.file))].map((file) => {
      if (!allowed.has(file)) throw new Error(`Invalid app source: ${file}`)
      return [file, readFileSync(path.join(APP_ROOT, file), 'utf8')]
    }))
    const result = applyTestIdTargets(inputs, targets)
    for (const [file, output] of result.app) {
      if (!dryRun && inputs.get(file) !== output) writeFileSync(path.join(APP_ROOT, file), output)
    }
    console.log(JSON.stringify({ dryRun, edits: result.changed }))
    return
  }
  const files = specFiles(args.filter((arg) => !['--dry-run', '--cleanup'].includes(arg)))
  const read = (file) => {
    const target = path.join(APP_ROOT, file)
    if (!lstatSync(target).isFile()) throw new Error(`Invalid source file: ${file}`)
    return [file, readFileSync(target, 'utf8')]
  }
  const specs = new Map(files.map(read))
  const app = cleanup ? new Map() : new Map(listTestIdSources().map(read))
  const result = convertTestIds(specs, app, { cleanup })
  const write = (before, after) => {
    for (const [file, updated] of after) {
      if (before.get(file) !== updated && !dryRun) writeFileSync(path.join(APP_ROOT, file), updated)
    }
  }
  write(app, result.app)
  write(specs, result.specs)
  console.log(JSON.stringify({
    dryRun, cleanup, edits: result.changed, appFiles: [...result.app].filter(([file, value]) => app.get(file) !== value).length,
    remaining: result.remaining, merges: result.merges,
  }))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
