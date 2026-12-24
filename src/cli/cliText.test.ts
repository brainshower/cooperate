// CLI text comes from the English-only CLI resources (CoOperate Rename REQ-016,
// INV-04): help, usage errors, the CLI's own errors and the app's messages to it.
// Test Plan: cooperate-rename §4.2.2
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from '../shared/brand'
import { CLI_RESOURCES, cliPlural, cliText, type CliKey } from '../shared/i18n/cliText'
import { PSEUDO_OPEN } from '../shared/i18n'
import { swappedBrandModule } from '../test/brandSwap'

/** Every leaf key of the CLI resources with its template. */
function leaves(node: unknown, prefix = ''): [CliKey, string][] {
  if (typeof node === 'string') return [[prefix as CliKey, node]]
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => leaves(value, prefix ? `${prefix}.${key}` : key))
}
const ALL = leaves(CLI_RESOURCES)

/** A stand-in for every placeholder a template names, except the registry ones. */
function paramsFor(template: string): Record<string, string> {
  const names = [...template.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]!).filter(name => name !== 'command' && name !== 'appName')
  return Object.fromEntries(names.map(name => [name, `<${name}>`]))
}

/** Source files outside tests, for the keys code asks for. */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

/** Calls whose argument is a message the CLI prints: error constructors, `super(…)` in the
 *  CLI's error classes, the pptx/media usage helpers and the stderr writers. */
function isMessageCall(node: ts.Node): node is ts.NewExpression | ts.CallExpression {
  if (ts.isNewExpression(node)) return ts.isIdentifier(node.expression) && /Error$/.test(node.expression.text)
  if (!ts.isCallExpression(node)) return false
  const callee = node.expression
  if (callee.kind === ts.SyntaxKind.SuperKeyword) return true
  if (ts.isIdentifier(callee)) return /UsageError$|^errorLine$/.test(callee.text)
  return ts.isPropertyAccessExpression(callee) && /^(stderr|stdout)$/.test(callee.name.text) && ts.isIdentifier(callee.expression) && callee.expression.text === 'deps'
}

/** The literals that make up a message expression: a string or template literal itself, or
 *  one reached through `a ? b : c`, `a + b`, `a ?? b`, `a || b`, parentheses or `as`. A
 *  literal inside another call (`cliText('key', …)`, `.join(', ')`) is not message text. */
function messageLiterals(node: ts.Expression): ts.Node[] {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return [node]
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return messageLiterals(node.expression)
  if (ts.isConditionalExpression(node)) return [...messageLiterals(node.whenTrue), ...messageLiterals(node.whenFalse)]
  if (ts.isBinaryExpression(node) && [ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
    return [...messageLiterals(node.left), ...messageLiterals(node.right)]
  }
  return []
}

/** `line: text` for every inline message literal in a source text. */
function inlineMessages(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (isMessageCall(node)) {
      for (const arg of node.arguments ?? []) {
        for (const literal of messageLiterals(arg)) {
          found.push(`${source.getLineAndCharacterOfPosition(literal.getStart()).line + 1}: ${literal.getText()}`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

afterEach(() => {
  vi.doUnmock('../shared/brand')
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('CLI resources', () => {
  it('T-U-20.1.31 every help block and CLI error renders with the command placeholder filled', () => {
    expect(ALL.length).toBeGreaterThan(30)
    for (const [key, template] of ALL) {
      const text = cliText(key, paramsFor(template))
      expect(text, key).not.toContain('{{')
      if (template.includes('{{command}}')) expect(text, key).toContain(BRAND.pinned.cliCommand)
    }
    // The help blocks the CLI prints, and the errors the app sends it, are all here.
    for (const key of ['main', 'context', 'browser', 'agent', 'codingAgent', 'search', 'ask', 'notify', 'map', 'artifact', 'board', 'data', 'extension', 'pptx', 'media', 'show', 'panel', 'editor', 'terminal']) {
      expect(CLI_RESOURCES.help, key).toHaveProperty(key)
    }
    for (const key of ['disabled', 'disabledError', 'askNeedsIdentity', 'renameHumanInSettings', 'permissionDenied', 'agentNameTaken']) {
      expect(CLI_RESOURCES.app, key).toHaveProperty(key)
    }
  })

  it('T-U-20.1.31 under the registry swap the placeholder takes the configured command', async () => {
    vi.resetModules()
    vi.doMock(import('../shared/brand'), () => swappedBrandModule())
    const swapped = await import('../shared/i18n/cliText')
    expect(swapped.cliText('errors.tryHelp')).toBe("Try 'zzcmd --help' for usage.")
    expect(swapped.cliText('app.askNeedsIdentity')).toBe(`zzcmd ask needs an agent identity. Run inside a ${BRAND.name} terminal with agent hooks, or see \`zzcmd agent whoami\`.`)
    expect(swapped.cliText('help.main')).not.toMatch(new RegExp(`\\b${BRAND.pinned.cliCommand}\\b(?![.-])`))
  })

  it('T-U-20.1.31 with CATE_I18N_PSEUDO=1 the UI is pseudo-localized while CLI output stays plain English', async () => {
    vi.stubEnv('CATE_I18N_PSEUDO', '1')
    vi.resetModules()
    const ui = await import('../shared/i18n')
    expect(ui.t('main:quit.confirm')).toBe(`⟦Quit ${BRAND.name}?⟧`)
    const pseudoCliText = (await import('../shared/i18n/cliText')).cliText
    for (const [key, template] of ALL) expect(pseudoCliText(key, paramsFor(template)), key).toBe(cliText(key, paramsFor(template)))
    const { run } = await import('./workspaceCli')
    const out: string[] = []
    const err: string[] = []
    await run(['--help'], { fetch: vi.fn(), env: {}, stdout: line => out.push(line), stderr: line => err.push(line) })
    await run(['no-such-command'], { fetch: vi.fn(), env: {}, stdout: line => out.push(line), stderr: line => err.push(line) })
    await run(['panel', 'list'], { fetch: vi.fn(), env: {}, stdout: line => out.push(line), stderr: line => err.push(line) })
    expect(out.join('\n')).toBe(cliText('help.main') + '\n\nExtensions:')
    expect(err).toStrictEqual([
      `${BRAND.pinned.cliCommand}: ${cliText('errors.usage.unknownCommand', { name: 'no-such-command' })}`,
      cliText('errors.tryHelp'),
      `${BRAND.pinned.cliCommand}: ${cliText('errors.endpointUnavailable', { apiVar: `${BRAND.pinned.envPrefix}API`, tokenVar: `${BRAND.pinned.envPrefix}TOKEN` })}`,
    ])
    expect([...out, ...err].join('\n')).not.toContain(PSEUDO_OPEN)
  })

  it('T-U-20.1.31 with CATE_I18N_PSEUDO=1 a usage error is printed in plain English', async () => {
    vi.stubEnv('CATE_I18N_PSEUDO', '1')
    vi.resetModules()
    const { run } = await import('./workspaceCli')
    const err: string[] = []
    const deps = { fetch: vi.fn(), env: {}, stdout: () => {}, stderr: (line: string) => err.push(line) }
    await expect(run(['agent', 'spawn', '--role', 'r', '--goal', 'g'], deps)).resolves.toBe(2)
    await expect(run(['map', 'frob'], deps)).resolves.toBe(2)
    await expect(run(['pptx', 'outline', 'deck.pptx', '--frob'], deps)).resolves.toBe(2)
    const command = BRAND.pinned.cliCommand
    expect(err[0]).toBe(`${command}: supply --task, --card or --board`)
    expect(err[2]).toBe(`${command}: unknown map command: frob`)
    expect(err[4]).toBe(`${command}: --frob is not valid for pptx outline\n${cliText('help.pptx')}`)
    expect(err.join('\n')).not.toContain(PSEUDO_OPEN)
  })

  it('T-U-20.1.31 the CLI source passes no inline message text to an error or to stderr', () => {
    for (const file of ['cli/workspaceCli.ts', 'shared/dataCommands.ts', 'shared/extensionCommands.ts']) {
      const full = path.resolve(__dirname, '..', file)
      expect(inlineMessages(full, fs.readFileSync(full, 'utf8')), file).toStrictEqual([])
    }
    // The check itself: each planted form is caught; text from cliText, codes and joins are not.
    const planted = [
      "throw new UsageError('missing thing')",
      'throw new UsageError(`unknown map command: ${command}`)',
      "throw new EnvError(ok ? cliText('errors.prefix') : 'fallback text')",
      "throw pptxUsageError('missing <deck>')",
      "deps.stderr(errorLine('boom'))",
      "deps.stderr('raw' + detail)",
      "super('Confirmation required')",
      "throw new Error(`HTTP ${status}`)",
    ]
    expect(inlineMessages('planted.ts', planted.join('\n'))).toHaveLength(planted.length)
    expect(inlineMessages('clean.ts', [
      "throw new UsageError(cliText('errors.usage.missing', { name: 'label' }))",
      "throw new UsageError(cliText('errors.resolve.noActor', { input: list.join(', ') }))",
      "deps.stderr(error.detail.slice('no-actor: '.length))",
      'throw new UsageError(error instanceof Error ? error.message : String(error))',
    ].join('\n'))).toStrictEqual([])
  })

  it('T-U-20.1.31 every key the code uses exists in the CLI resources', () => {
    const known = new Set(ALL.map(([key]) => key))
    const used = new Set<string>()
    for (const file of sourceFiles(path.resolve(__dirname, '..'))) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/\bcliText\(\s*'([^']+)'/g)) used.add(match[1]!)
      // A counted string is used through both of its forms.
      for (const match of source.matchAll(/\bcliPlural\(\s*'([^']+)'/g)) for (const form of ['one', 'other']) used.add(`${match[1]}_${form}`)
    }
    expect(used.size).toBeGreaterThan(30)
    expect([...used].filter(key => !known.has(key as CliKey))).toStrictEqual([])
    // Nothing in the resources is left unused.
    expect(ALL.map(([key]) => key).filter(key => !used.has(key))).toStrictEqual([])
  })

  it('T-U-20.1.31 no resource string spells a command or product name', () => {
    const names = new RegExp(`\\b(${[BRAND.pinned.cliCommand, BRAND.name, ...BRAND.formerNames].join('|')})\\b(?![.-])`)
    expect(ALL.filter(([, template]) => names.test(template)).map(([key]) => key)).toStrictEqual([])
  })

  it('T-U-20.1.31 an unknown key throws; an unfilled placeholder stays visible; a value is not expanded again', () => {
    expect(() => cliText('help.nope' as CliKey)).toThrow('no CLI text for help.nope')
    expect(() => cliText('help' as CliKey)).toThrow('no CLI text for help')
    expect(cliText('errors.requestFailed', { api: 'http://x' })).toBe('request to http://x failed: {{message}}')
    expect(cliText('errors.prefix', { message: '{{command}}' })).toBe(`${BRAND.pinned.cliCommand}: {{command}}`)
  })

  it('a counted string takes its one or other form by the count, which it fills', () => {
    expect(cliPlural('extensionOutput.results', 1)).toBe(cliText('extensionOutput.results_one', { count: 1 }))
    expect(cliPlural('extensionOutput.results', 0)).toBe(cliText('extensionOutput.results_other', { count: 0 }))
    expect(cliPlural('extensionOutput.changes', 3)).toBe(cliText('extensionOutput.changes_other', { count: 3 }))
    expect(cliPlural('extensionOutput.changes', 3)).toContain('3')
  })
})
