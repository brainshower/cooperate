import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import { parseExternalToolsAnchor } from '../renderer/settings/externalToolSettingsAnchor'
import { settingsRegistryFor } from '../renderer/settings/registry'
// Every setting the code defines, including those this build hides (release
// services, skills catalog): hidden code may still link to them.
const SETTINGS_REGISTRY = settingsRegistryFor(true, true)
import {
  GLOBAL_SECTION_IDS,
  WORKSPACE_SECTION_IDS,
} from '../renderer/settings/settingsSections'
import { BUILT_IN_TOOLS } from '../shared/externalTools/builtIns'
import { AGENTS } from '../shared/agents'
import { BUILTIN_API_KEY_PROVIDERS } from '../shared/connectionProviders'

// Every way into Settings in src/: `openSettings(...)` calls and `<SettingsLink>` elements.
// A target is read from source as `screen:section#anchor`. Fields that branch on the same
// condition (`kind === 'not-set-up' ? … : …` in both section and anchor) branch together.

type Field = string | undefined
interface Target {
  file: string
  line: number
  screen: Field
  section: Field
  anchor: Field
  /** Source text of a field that isn't a string literal, keyed by field name. */
  computed: Record<string, string>
  stringArgument: boolean
}

const COMPUTED = '\u0000computed:'

function sources(dir = 'src'): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const full = path.join(dir, item.name)
    if (item.isDirectory()) return sources(full)
    return /\.tsx?$/.test(item.name) && !item.name.includes('.test.') ? [full] : []
  })
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression
  return current
}

/** Every condition text a field depends on, so variants can be enumerated together. */
function conditionsOf(node: ts.Node, ast: ts.SourceFile, into: Set<string>): void {
  if (ts.isConditionalExpression(node)) into.add(node.condition.getText(ast))
  ts.forEachChild(node, (child) => conditionsOf(child, ast, into))
}

function valueOf(node: ts.Expression, ast: ts.SourceFile, truth: Map<string, boolean>): Field {
  const inner = unwrap(node)
  if (ts.isStringLiteralLike(inner)) return inner.text
  if (ts.isIdentifier(inner) && inner.text === 'undefined') return undefined
  if (ts.isConditionalExpression(inner)) {
    const branch = truth.get(inner.condition.getText(ast)) ? inner.whenTrue : inner.whenFalse
    return valueOf(branch, ast, truth)
  }
  return COMPUTED + inner.getText(ast)
}

/** The fields of an object-literal target, following spreads of conditional objects. */
function fieldsOf(
  node: ts.Expression,
  ast: ts.SourceFile,
  truth: Map<string, boolean>,
): Map<string, Field> | null {
  const inner = unwrap(node)
  if (ts.isConditionalExpression(inner)) {
    const branch = truth.get(inner.condition.getText(ast)) ? inner.whenTrue : inner.whenFalse
    return fieldsOf(branch, ast, truth)
  }
  if (!ts.isObjectLiteralExpression(inner)) return null
  const fields = new Map<string, Field>()
  for (const property of inner.properties) {
    if (ts.isPropertyAssignment(property))
      fields.set(property.name.getText(ast), valueOf(property.initializer, ast, truth))
    else if (ts.isShorthandPropertyAssignment(property))
      fields.set(property.name.text, COMPUTED + property.name.text)
    else if (ts.isSpreadAssignment(property)) {
      const spread = fieldsOf(property.expression, ast, truth)
      if (spread) for (const [key, value] of spread) fields.set(key, value)
    }
  }
  return fields
}

function variants(conditions: Set<string>): Map<string, boolean>[] {
  let all = [new Map<string, boolean>()]
  for (const condition of conditions)
    all = all.flatMap((truth) => [true, false].map((value) => new Map(truth).set(condition, value)))
  return all
}

function toTarget(file: string, line: number, fields: Map<string, Field>): Target {
  const computed: Record<string, string> = {}
  const read = (key: string): Field => {
    const value = fields.get(key)
    if (value?.startsWith(COMPUTED)) {
      computed[key] = value.slice(COMPUTED.length)
      return undefined
    }
    return value
  }
  return {
    file,
    line,
    screen: read('screen'),
    section: read('section'),
    anchor: read('anchor'),
    computed,
    stringArgument: false,
  }
}

function collectTargets(): Target[] {
  const targets: Target[] = []
  for (const file of sources()) {
    const text = fs.readFileSync(file, 'utf8')
    const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
    const lineOf = (node: ts.Node) => ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1
    const visit = (node: ts.Node): void => {
      const isCall =
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'openSettings'
      if (isCall) {
        const argument = node.arguments[0]
        if (!argument) {
          targets.push({ ...toTarget(file, lineOf(node), new Map()), screen: '(default)' })
        } else if (ts.isStringLiteralLike(unwrap(argument))) {
          targets.push({ ...toTarget(file, lineOf(node), new Map()), stringArgument: true })
        } else {
          const conditions = new Set<string>()
          conditionsOf(argument, ast, conditions)
          for (const truth of variants(conditions)) {
            const fields = fieldsOf(argument, ast, truth)
            targets.push(
              fields
                ? toTarget(file, lineOf(node), fields)
                : {
                    ...toTarget(file, lineOf(node), new Map()),
                    computed: { target: argument.getText(ast) },
                  },
            )
          }
        }
      }
      const isLink =
        (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
        node.tagName.getText(ast) === 'SettingsLink'
      if (isLink) {
        const attributes = new Map<string, Field>()
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute)) continue
          const init = attribute.initializer
          const value =
            init && ts.isStringLiteral(init)
              ? init.text
              : init && ts.isJsxExpression(init) && init.expression
                ? valueOf(init.expression, ast, new Map())
                : undefined
          attributes.set(attribute.name.getText(ast), value)
        }
        // SettingsLink opens Workspace Configuration when given a workspace, else Global.
        attributes.set('screen', attributes.has('workspaceId') ? 'workspace' : 'global')
        targets.push(toTarget(file, lineOf(node), attributes))
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
  }
  return targets
}

const TARGETS = collectTargets()
const label = (target: Target) =>
  `${target.screen ?? target.computed.screen}:${target.section ?? ''}${target.anchor ? `#${target.anchor}` : ''}`
const where = (target: Target) => `${target.file}:${target.line}`

// Targets built at run time, and the values each can take. Anything computed that isn't
// listed here fails the test, so a new computed target has to be resolved here first.
const SUBSCRIPTION_IDS = ['openai-codex', 'github-copilot']
const builtInAnchors = BUILT_IN_TOOLS.map(tool => tool.id)
const COMPUTED_ANCHORS: Record<string, string[]> = {
  'src/agent/renderer/SetupCard.tsx|anchor': [...builtInAnchors, 'proposal:fixture', 'tool:sample', 'tool:sample?edit=1'],
  "src/agent/renderer/ToolActivityRow.tsx|`tool:${external.toolId}${refused ? `?action=${encodeURIComponent(external.action)}` : ''}`": ['tool:sample', 'tool:sample?action=read'],
  'src/agent/renderer/ToolActivityRow.tsx|`tool:${external.toolId}?registered=1`': ['tool:sample?registered=1'],
  'src/renderer/settings/ExternalToolsSettings.tsx|id': builtInAnchors,
  'src/agent/renderer/ChatCodingAgentCard.tsx|agentId': AGENTS.map((agent) => agent.id),
  'src/renderer/panels/TerminalSetupNotice.tsx|agent.id': AGENTS.map((agent) => agent.id),
  'src/agent/renderer/ChatErrorCard.tsx|`${model.provider}-subscription`': SUBSCRIPTION_IDS.map(
    (id) => `${id}-subscription`,
  ),
  'src/agent/renderer/ChatErrorCard.tsx|model.provider': [
    'anthropic',
    ...BUILTIN_API_KEY_PROVIDERS.map((provider) => provider.id),
  ],
}
// Pass-through targets: the caller forwards a target it was given, or one read from a
// registry entry, so there is nothing literal to check at this call.
const PASS_THROUGH = new Set([
  'src/renderer/lib/e2eHarness.ts',
  'src/renderer/settings/SettingsLink.tsx',
  'src/renderer/settings/SettingsDialog.tsx',
  // The attention row carries a section and resolves it against the Global registry.
  'src/renderer/settings/SettingsAttention.tsx',
  // A notice's link opens the target its sender gave it; the capture folder anchors the
  // flag notice uses are checked against the registry in AdvancedSettings.test.tsx.
  'src/renderer/ui/TransientNotice.tsx',
])

test('phase17 T-U-004 every settings target in src resolves to a registry entry of its screen and section', () => {
  const problems: string[] = []
  let anchors = 0
  for (const target of TARGETS) {
    if (target.stringArgument || target.screen === '(default)') continue
    const computedKeys = Object.keys(target.computed)
    if (PASS_THROUGH.has(target.file)) continue
    // Palette results pass through an entry from the matching settings registry.
    if (target.file === 'src/renderer/ui/CommandPalette.tsx' &&
        target.computed.screen === 'screen' && target.computed.section === 'resolveSectionForScreen(screen, section)' &&
        target.computed.anchor === 'anchor') continue
    const unresolved = computedKeys.filter(
      (key) => !(key === 'anchor' && `${target.file}|${target.computed.anchor}` in COMPUTED_ANCHORS),
    )
    if (unresolved.length) {
      problems.push(`${where(target)}: computed ${unresolved.join(', ')} is not resolved here`)
      continue
    }
    if (target.screen !== 'global' && target.screen !== 'workspace') {
      problems.push(`${where(target)}: target names no screen`)
      continue
    }
    const sections: readonly string[] =
      target.screen === 'global' ? GLOBAL_SECTION_IDS : WORKSPACE_SECTION_IDS
    if (target.section !== undefined && !sections.includes(target.section))
      problems.push(`${where(target)}: ${label(target)} is not a ${target.screen} section`)
    const values =
      target.computed.anchor !== undefined
        ? COMPUTED_ANCHORS[`${target.file}|${target.computed.anchor}`]
        : target.anchor !== undefined
          ? [target.anchor]
          : []
    for (const anchor of values) {
      anchors++
      const entry = SETTINGS_REGISTRY.find(
        (item) =>
          item.screen === target.screen && item.section === target.section && item.anchor === anchor,
      )
      const itemRoute = target.screen === 'global' && target.section === 'external-tools' && parseExternalToolsAnchor(anchor)
      if (!entry && !itemRoute) problems.push(`${where(target)}: ${target.screen}:${target.section}#${anchor}`)
    }
  }
  expect(problems).toStrictEqual([])
  // The examples the plan names are among the checked targets.
  const checked = new Set(TARGETS.map(label))
  for (const example of ['global:connections#ai-models', 'global:ai#global-skills'])
    expect(checked, example).toContain(example)
  expect(
    TARGETS.some((target) => target.computed.anchor === 'agent.id' && target.section === 'terminal-agents'),
  ).toBe(true)
  expect(anchors).toBeGreaterThan(20)
})

test('phase17 T-U-004 the target check rejects an anchor of the wrong screen or an unregistered one', () => {
  const resolves = (screen: string, section: string, anchor: string) =>
    SETTINGS_REGISTRY.some(
      (item) => item.screen === screen && item.section === section && item.anchor === anchor,
    )
  expect(resolves('global', 'connections', 'ai-models')).toBe(true)
  // `show-status` is a Workspace terminal-agents group, not a Global one.
  expect(resolves('workspace', 'terminal-agents', 'show-status')).toBe(true)
  expect(resolves('global', 'terminal-agents', 'show-status')).toBe(false)
  expect(resolves('global', 'connections', 'providers')).toBe(false)
})

// Old section ids that must never come back as a target (no aliases are kept).
const OLD_IDS = [
  'agent hooks', 'agentHooks', 'providers', 'cli', 'agent', 'cooperate agent', 'shortcuts',
  'skills', 'file explorer', 'fileExplorer', 'sidebar', 'notifications', 'updates',
  'worktree', 'search',
]

// The callers Spec §5.1 lists, and where the mapping in Research "Section ids and anchors"
// and "Links into Settings that need new targets" sends each one now.
const CALLER_TARGETS: Record<string, string[]> = {
  // The terminal header's "agent hooks" link moved into this notice above the terminal.
  'src/renderer/panels/TerminalSetupNotice.tsx': ['workspace:terminal-agents'],
  'src/renderer/settings/VoiceModelMenu.tsx': ['global:connections#ai-models'],
  'src/agent/renderer/ChatPanelToolCard.tsx': ['global:terminal-agents'],
  'src/agent/renderer/AgentChatView.tsx': ['global:connections#ai-models'],
  'src/agent/renderer/AgentComposer.tsx': ['global:connections#ai-models'],
  'src/agent/renderer/ChatWebSearchCard.tsx': ['global:external-tools#built-in-tools'],
  'src/agent/renderer/voice/VoiceView.tsx': [
    'global:voice', 'global:connections#voice', 'global:connections#ai-models',
  ],
  'src/renderer/help/QuickView.tsx': ['(default):', 'global:keyboard-shortcuts'],
  'src/renderer/panels/BrowserSettingsSheet.tsx': ['global:browser'],
  'src/renderer/voice/dictation/DictationHost.tsx': ['global:connections#voice', 'global:voice'],
  'src/renderer/nav/NavSidebar.tsx': ['(default):', 'workspace:'],
  'src/renderer/ui/CommandPalette.tsx': ['(default):', 'workspace:', 'screen:'],
  // The palette's Skills command: workspace skills with a folder, else Global AI.
  'src/renderer/stores/uiStore.ts': ['workspace:skills', 'global:ai#global-skills'],
}

test('phase17 T-U-010 no settings caller passes a string or an old id, and the listed callers match the mapping', () => {
  const strings = TARGETS.filter((target) => target.stringArgument).map(where)
  expect(strings).toStrictEqual([])
  const old = TARGETS.filter(
    (target) =>
      OLD_IDS.includes(target.section ?? '') &&
      !(target.screen === 'workspace' && target.section === 'skills'),
  ).map((target) => `${where(target)}: ${label(target)}`)
  expect(old).toStrictEqual([])
  for (const [file, expected] of Object.entries(CALLER_TARGETS)) {
    const actual = [...new Set(TARGETS.filter((target) => target.file === file).map(label))]
    expect(actual.sort(), file).toStrictEqual([...expected].sort())
  }
})

test('phase17 T-U-010 the caller scan sees string targets and branches that share a condition', () => {
  const file = 'fixture.tsx'
  const source = [
    "ui.openSettings('agent')",
    "ui.openSettings({ screen: 'global', section: ok ? 'connections' : 'voice',",
    "  anchor: ok ? 'voice' : undefined })",
  ].join('\n')
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const calls: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  expect(ts.isStringLiteralLike(unwrap(calls[0].arguments[0]))).toBe(true)
  const conditions = new Set<string>()
  conditionsOf(calls[1].arguments[0], ast, conditions)
  const seen = variants(conditions).map((truth) =>
    label(toTarget(file, 1, fieldsOf(calls[1].arguments[0], ast, truth)!)))
  expect(seen.sort()).toStrictEqual(['global:connections#voice', 'global:voice'])
})
