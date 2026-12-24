// Test Plan: phase-4-ask-channel §4.2
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import ts from 'typescript'
import { transitionEntry } from '../main/interrupts/instrumentation'
import type { Interrupt } from '../shared/types'

function source(filename: string) {
  return ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
}
function keys(node: ts.TypeLiteralNode | ts.InterfaceDeclaration) {
  return node.members.map(member => {
    expect(ts.isPropertySignature(member)).toBe(true)
    return member.name?.getText()
  }).sort()
}

test('T-U-4.2.06 limits Acquire payload to site/panelId and instrumentation to structural metadata', () => {
  const types = source('src/shared/types.ts')
  const interrupt = types.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'Interrupt') as ts.InterfaceDeclaration
  const payload = interrupt.members.find(node => node.name?.getText() === 'payload') as ts.PropertySignature
  expect(ts.isUnionTypeNode(payload.type!)).toBe(true)
  const acquire = (payload.type as ts.UnionTypeNode).types.find(node => ts.isTypeLiteralNode(node)
    && node.members.some(member => member.name?.getText() === 'site')) as ts.TypeLiteralNode
  expect(keys(acquire)).toStrictEqual(['panelId', 'site'])
  for (const member of acquire.members) {
    expect((member as ts.PropertySignature).type?.kind).toBe(ts.SyntaxKind.StringKeyword)
    expect((member as ts.PropertySignature).questionToken).toBeUndefined()
  }
  const instrumentation = source('src/main/interrupts/instrumentation.ts')
  const entry = instrumentation.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'InterruptLogEntry') as ts.InterfaceDeclaration
  const metadata = ['t', 'id', 'source', 'reason', 'tier', 'workspaceId', 'actorId', 'event', 'resolution', 'waitedMs'].sort()
  expect(keys(entry)).toStrictEqual(metadata)
  const record: Interrupt = {
    id: 'acquire', actor: { id: 'agent', displayName: 'Ada', kind: 'agent', color: '#123456' },
    workspaceId: 'ws', surfaceId: 'browser', source: 'cate-ask', reason: 'acquire',
    blocking: true, reversibility: 'reversible', tier: 'timeSensitive', affordances: { accept: true },
    payload: { site: 'archive.example', panelId: 'browser' }, createdAt: 1, state: 'answered', resolution: 'accept',
  }
  for (const event of ['created', 'notified', 'resolved'] as const) {
    const logged = transitionEntry(record, event, 2)
    expect(Object.keys(logged).sort()).toStrictEqual(metadata.filter(key => event === 'resolved' || !['resolution', 'waitedMs'].includes(key)))
    expect(logged.reason).toBe('acquire')
    expect(JSON.stringify(logged)).not.toContain('archive.example')
  }
})
