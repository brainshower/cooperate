#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter } from 'eslint'
import playwright from 'eslint-plugin-playwright'
import tseslint from 'typescript-eslint'
import ts from 'typescript'
import { headerPlanFields, listPlans, loadPlanKeys, planCitations, resolvePlan } from './e2e-trace-check.mjs'

const APP_ROOT = path.resolve(import.meta.dirname, '..')
const E2E_DIR = path.join(APP_ROOT, 'e2e')
const TIMEOUT_FILE = path.join(E2E_DIR, 'fixtures', 'timeouts.ts')
const lintRules = {
  'strict-equality': 'playwright/prefer-strict-equal',
  'action-timeouts': 'playwright/no-action-timeout',
  'named-timeouts': 'playwright/no-magic-timeouts',
  'setup-hooks': 'playwright/require-hook',
}
const linter = new Linter()
function diagnostics(source, file, rule) {
  return linter.verify(source, {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { playwright },
    rules: { [rule]: 'warn' },
  }, file)
}

export function applyEdits(source, edits) {
  let limit = source.length
  for (const { range: [start, end], text } of edits.toSorted((a, b) => b.range[0] - a.range[0])) {
    if (end > limit || end < start || start < 0) throw new Error('overlapping or invalid source edits')
    source = source.slice(0, start) + text + source.slice(end)
    limit = start
  }
  return source
}

function nodesByOffset(tree) {
  const nodes = new Map()
  const visit = (node) => {
    const start = node.getStart(tree)
    if (!nodes.has(start)) nodes.set(start, [])
    nodes.get(start).push(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return nodes
}

function actionTimeoutEdit(property, tree) {
  if (!property || !ts.isPropertyAssignment(property)) return
  const object = property.parent
  const properties = object.properties
  const index = properties.indexOf(property)
  const previous = properties[index - 1]
  const next = properties[index + 1]
  if (next) return { range: [property.getStart(tree), next.getStart(tree)], text: '' }
  if (previous) return { range: [previous.end, property.end], text: '' }
  const args = object.parent.arguments
  if (!args) return
  const preceding = args.at(-2)
  return { range: [preceding?.end ?? object.getStart(tree), object.end], text: '' }
}

function numberValue(node) {
  if (!node) return
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (ts.isParenthesizedExpression(node)) return numberValue(node.expression)
  if (ts.isPrefixUnaryExpression(node)) {
    const n = numberValue(node.operand)
    if (node.operator === ts.SyntaxKind.PlusToken) return n
    if (node.operator === ts.SyntaxKind.MinusToken) return -n
  }
  if (ts.isBinaryExpression(node)) {
    const left = numberValue(node.left)
    const right = numberValue(node.right)
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return left + right
    if (node.operatorToken.kind === ts.SyntaxKind.MinusToken) return left - right
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return left * right
    if (node.operatorToken.kind === ts.SyntaxKind.SlashToken) return left / right
  }
}

function setupEdit(statement, tree) {
  if (!statement || !(ts.isSourceFile(statement.parent) || ts.isBlock(statement.parent))) return
  const binding = tree.statements.flatMap((node) => {
    if (!ts.isImportDeclaration(node)) return []
    const named = node.importClause?.namedBindings
    if (!named || !ts.isNamedImports(named)) return []
    return named.elements.filter((entry) => (entry.propertyName ?? entry.name).text === 'test').map((entry) => entry.name.text)
  })[0]
  if (!binding) return
  const start = statement.getStart(tree)
  const sourceLine = tree.getLineAndCharacterOfPosition(start).line
  const indentation = tree.text.slice(tree.getPositionOfLineAndCharacter(sourceLine, 0), start)
  if (/\S/.test(indentation)) return
  if (ts.isVariableStatement(statement)) {
    const declarations = statement.declarationList.declarations
    const first = declarations[0]
    if (!(statement.declarationList.flags & ts.NodeFlags.Let) || declarations.length !== 1 || !ts.isIdentifier(first.name) || !first.initializer) return
    const initializer = first.initializer
    const type = first.type?.getText(tree) ?? (ts.isStringLiteralLike(initializer) ? 'string'
      : ts.isNumericLiteral(initializer) ? 'number'
      : [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(initializer.kind) ? 'boolean' : null)
    if (!type) return
    const name = first.name.text
    const statements = statement.parent.statements
    const relevant = statements.filter((node) => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
      ts.isPropertyAccessExpression(node.expression.expression) && node.expression.expression.name.text === 'beforeAll')
    if (relevant.some((node) => new RegExp(`\\b${name.replaceAll('$', '\\$')}\\b`).test(node.getText(tree)))) return
    return { range: [start, statement.end], text: `let ${name}: ${type}\n${indentation}${binding}.beforeEach(() => {\n${indentation}  ${name} = ${initializer.getText(tree)}\n${indentation}})` }
  }
  if (!ts.isExpressionStatement(statement)) return
  const text = statement.getText(tree).split('\n').map((line) => indentation + '  ' + line.trimStart()).join('\n')
  return { range: [start, statement.end], text: `${binding}.beforeEach(() => {\n${text}\n${indentation}})` }
}

export function convertLint(source, { kind, file }) {
  const rule = lintRules[kind]
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const nodes = nodesByOffset(tree)
  const edits = []
  const timeouts = new Map()
  for (const diagnostic of diagnostics(source, file, rule)) {
    if (diagnostic.ruleId !== rule) continue
    const offset = tree.getPositionOfLineAndCharacter(diagnostic.line - 1, diagnostic.column - 1)
    const end = tree.getPositionOfLineAndCharacter(diagnostic.endLine - 1, diagnostic.endColumn - 1)
    const candidates = nodes.get(offset)?.filter((node) => node.end === end) ?? []
    let edit
    if (kind === 'strict-equality') edit = diagnostic.suggestions?.[0]?.fix
    if (kind === 'action-timeouts') {
      const deletion = actionTimeoutEdit(candidates.find(ts.isPropertyAssignment), tree)
      if (deletion && !/\/\*|\/\//.test(source.slice(...deletion.range))) edit = deletion
    }
    if (kind === 'setup-hooks') edit = setupEdit(candidates.find((node) => ts.isExpressionStatement(node) || ts.isVariableStatement(node)), tree)
    if (kind === 'named-timeouts') {
      const value = numberValue(candidates.find(ts.isExpression))
      if (Number.isFinite(value) && value >= 0) {
        const name = `E2E_TIMEOUT_${String(value).replaceAll(/\W/g, '_')}_MS`
        timeouts.set(name, value)
        edit = { range: [offset, end], text: name }
      }
    }
    if (edit) edits.push(edit)
  }
  const changed = edits.length
  if (timeouts.size) {
    const start = tree.statements[0].getStart(tree)
    const fixture = './' + path.posix.relative(path.posix.dirname(file), 'e2e/fixtures/timeouts').replace(/^\.\//, '')
    const missing = [...timeouts.keys()].filter((name) => !source.includes(name))
    if (missing.length) edits.push({ range: [start, start], text: `import { ${missing.sort().join(', ')} } from '${fixture}'\n` })
  }
  const updated = applyEdits(source, edits)
  const remaining = diagnostics(updated, file, rule).filter((message) => message.ruleId === rule || message.fatal).map(({ line, message }) => ({ file, line, message }))
  return { source: updated, changed, remaining, timeouts: [...timeouts] }
}

export function convertPlanKeys(source, { file, plans, lines, convertHeader = true }) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const byPath = new Map([...plans].map(([key, plan]) => [plan, key]))
  const inventory = [...byPath.keys()]
  const edits = []
  const remaining = []
  const resolve = (citation, line) => {
    const key = byPath.get(resolvePlan(citation, inventory, plans))
    if (!key) remaining.push({ file, line, message: `Unknown or archived plan: ${citation}` })
    return key
  }
  if (convertHeader) {
    for (const field of headerPlanFields(source)) {
      const parts = planCitations(field.text)
      const converted = parts.map((part) => {
        const key = resolve(part.cite, field.line)
        return key ? key + part.tail : part.text
      })
      if (!parts.some((part) => part.isPath) || converted.every((text, index) => text === parts[index].text)) continue
      const start = tree.getPositionOfLineAndCharacter(field.line - 1, 0)
      const endLine = tree.getLineEndOfPosition(tree.getPositionOfLineAndCharacter(field.endLine - 1, 0))
      edits.push({ range: [start, endLine], text: field.prefix + converted.join(', ') })
    }
  }
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const property = (name) => node.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(tree).replace(/['"]/g, '') === name)?.initializer
      const type = property('type')
      const description = property('description')
      if (type && ts.isStringLiteralLike(type) && type.text === 'plan' && description && ts.isStringLiteralLike(description)) {
        const line = tree.getLineAndCharacterOfPosition(description.getStart(tree)).line + 1
        if (!lines || lines.has(line)) {
          const key = resolve(description.text, line)
          if (key && key !== description.text) {
            const start = description.getStart(tree)
            edits.push({ range: [start + 1, description.end - 1], text: key })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { source: applyEdits(source, edits), changed: edits.length, remaining, timeouts: [], edits }
}

export function summarizeConversion({ kind, dryRun, changes }) {
  return {
    kind, dryRun,
    files: changes.filter((change) => change.changed > 0).length,
    edits: changes.reduce((sum, change) => sum + change.changed, 0),
    remaining: changes.flatMap((change) => change.remaining),
  }
}

export function specFiles(args) {
  if (args.length === 1 && args[0] === '--all') return readdirSync(E2E_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts')).map((entry) => 'e2e/' + entry.name).sort()
  if (args.length === 0 || args.some((file) => !/^(?:e2e\/)?[\w.-]+\.spec\.ts$/.test(file))) {
    throw new Error('Select --all or one or more e2e spec filenames.')
  }
  return [...new Set(args.map((file) => 'e2e/' + path.basename(file)))].sort()
}

function main(args) {
  const dryRun = args.includes('--dry-run')
  const [kind, ...selection] = args.filter((arg) => arg !== '--dry-run')
  const convertPlans = kind === 'plan-keys'
  if (!convertPlans && !Object.hasOwn(lintRules, kind)) throw new Error(`Select one of: plan-keys, ${Object.keys(lintRules).join(', ')}`)
  const plans = convertPlans ? loadPlanKeys(listPlans()) : undefined
  if (convertPlans && !plans) throw new Error('Plan key conversion needs the private plan lookup.')
  const files = specFiles(selection)
  const changes = files.map((file) => {
    const target = path.join(APP_ROOT, file)
    if (!lstatSync(target).isFile()) throw new Error(`Invalid spec: ${file}`)
    const source = readFileSync(target, 'utf8')
    return convertPlans ? convertPlanKeys(source, { file, plans }) : convertLint(source, { kind, file })
  })
  if (!dryRun) {
    const timeouts = new Map(changes.flatMap((change) => change.timeouts))
    if (timeouts.size) {
      if (existsSync(TIMEOUT_FILE) && !lstatSync(TIMEOUT_FILE).isFile()) throw new Error('Invalid timeout fixture')
      const existing = existsSync(TIMEOUT_FILE) ? readFileSync(TIMEOUT_FILE, 'utf8') : '// Named limits shared by E2E specs. Values are milliseconds.\n'
      const additions = [...timeouts].sort().filter(([name]) => !existing.includes(`export const ${name} =`))
      if (additions.length) writeFileSync(TIMEOUT_FILE, existing + additions.map(([name, value]) => `export const ${name} = ${value}\n`).join(''))
    }
    files.forEach((file, index) => {
      if (changes[index].changed) writeFileSync(path.join(APP_ROOT, file), changes[index].source)
    })
  }
  console.log(JSON.stringify(summarizeConversion({ kind, dryRun, changes })))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
