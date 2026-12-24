// Test Plans: phase-4-ask-channel §4.1, phase-5-multi-agent-research §4.1
import { expect, vi, test } from 'vitest'
import type { InterruptTier, InterruptReason, InterruptSource } from '../../shared/types'
import { deriveTier, validateReason } from './tier'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

test('T-U-4.1.07 no front door supplies a tier when creating a record', () => {
  for (const relative of ['../../agent/main/codingManager.ts', '../extensions/extensionHostHandlers.ts', '../ipc/agentHookEvents.ts']) {
    const source = ts.createSourceFile(relative, fs.readFileSync(path.join(__dirname, relative), 'utf8'), ts.ScriptTarget.Latest, true)
    const supplied: string[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'create') {
        for (const argument of node.arguments) if (ts.isObjectLiteralExpression(argument)) {
          for (const property of argument.properties) if (property.name && property.name.getText(source).replace(/['"]/g, '') === 'tier') supplied.push(property.getText(source))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    expect(supplied, relative).toStrictEqual([])
  }
})
test('T-U-4.1.07 exhaustive tier table ignores caller tier and excludes critical', () => {
  const expected = { 'comment-reply': 'active', question: 'active', authorize: 'active', 'disambiguate-goal': 'timeSensitive', 'disambiguate-input': 'active', acquire: 'timeSensitive', inform: 'passive', escalate: 'active', 'join-request': 'active', 'claim-return-request': 'active', stalled: 'passive', 'human-took-over': 'passive' }
  const warn = vi.fn()
  for (const reason of Object.keys(expected) as InterruptReason[]) for (const reversibility of ['reversible', 'irreversible'] as const) for (const source of ['ask_user', 'extension-dialog', 'cate-ask', 'terminal-hook', 'notify', 'system', 'worker-return'] as InterruptSource[]) {
    const tier = deriveTier({ reason, reversibility, source, blocking: source !== 'notify', tier: 'critical' }, warn)
    expect(tier).toBe(source === 'terminal-hook' ? 'passive' : reason === 'authorize' && reversibility === 'irreversible' ? 'timeSensitive' : expected[reason])
    expect(tier).not.toBe('critical')
  }
  expect(warn).toHaveBeenCalledTimes(168)
  // @ts-expect-error Critical is forbidden by the public contract.
  const invalid: InterruptTier = 'critical'
  expect(invalid).toBe('critical')
})

test('T-U-5.1.51 accepts the attention and comment-reply reasons, no handoff, and the two new sources', () => {
  const source = ts.createSourceFile('types.ts', fs.readFileSync(path.join(__dirname, '../../shared/types.ts'), 'utf8'), ts.ScriptTarget.Latest, true)
  const members = (name: string) => {
    const alias = source.statements.find((node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === name)!
    expect(ts.isUnionTypeNode(alias.type)).toBe(true)
    return (alias.type as ts.UnionTypeNode).types.map((member) => member.getText(source).replace(/'/g, ''))
  }
  const reasons = members('InterruptReason')
  expect(reasons).toStrictEqual(['question', 'authorize', 'disambiguate-goal', 'disambiguate-input', 'acquire', 'inform', 'escalate', 'stalled', 'human-took-over', 'join-request', 'claim-return-request', 'comment-reply'])
  for (const reason of reasons) expect(validateReason(reason)).toBe(reason)
  expect(() => validateReason('handoff')).toThrow()
  expect(members('InterruptSource')).toStrictEqual(expect.arrayContaining(['system', 'worker-return']))
})
