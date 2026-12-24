// Test Plan: external-tools §4.8.2
import { expect, vi, test } from 'vitest'
import type { ImportedTool } from '../../shared/externalTools/imports'
import type { ToolRecord } from '../../shared/externalTools/types'
import type { createGallerySetup } from './gallerySetup'
import type { createToolImporter } from './imports'
import { createToolProposals, setupDraft } from './proposals'
import type { externalToolHost } from './toolHost'

const caller = { actorId: 'agent', workspaceId: 'work', callRef: 'call' }
const input = { kind: 'tool', name: 'Sample', url: 'https://example.invalid/mcp', signIn: 'key' }

function fixture(importer = {} as ReturnType<typeof createToolImporter>) {
  const added: ToolRecord[] = []
  const addProposal = vi.fn(async (_id: string, record: ToolRecord) => {
    added.push(record)
    return { health: { status: 'connected' } }
  })
  const cancelProposal = vi.fn()
  const host = { get: (id: string) => added.find(record => record.id === id) }
  const setup = { addProposal, cancelProposal }
  const proposals = createToolProposals(host as unknown as typeof externalToolHost,
    setup as unknown as ReturnType<typeof createGallerySetup>, importer)
  return { proposals, addProposal, cancelProposal }
}

test('uses the built-in settings for Brave and rejects keys in agent-authored addresses or arguments', () => {
  expect(setupDraft({ kind: 'tool', name: 'Brave Search', command: 'npx', args: ['@modelcontextprotocol/server-brave-search'] }).builtIn).toBe('brave')
  expect(setupDraft({ kind: 'tool', name: 'Firecrawl', url: 'https://mcp.firecrawl.dev/mcp' }).builtIn).toBe('firecrawl')
  expect(() => setupDraft({ ...input, url: 'https://example.invalid/mcp?api_key=fixture' })).toThrow()
  expect(() => setupDraft({ kind: 'tool', name: 'Sample', command: 'node', args: ['--api-key', 'fixture'] })).toThrow()
})

// Main-side evidence for T-I-21b.4.01 and INV-01.
test('keeps the user’s key out of proposal state and the response to the agent', async () => {
  const { proposals, addProposal } = fixture()
  const reply = proposals.propose(caller, input)
  const [pending] = proposals.list()
  expect(addProposal).not.toHaveBeenCalled()
  await proposals.respond(pending.id, { decision: 'add', keys: { wrong: 'fixture' } })
  expect(proposals.list()[0].failure?.status).toBe('not-working')
  expect(addProposal).not.toHaveBeenCalled()
  await proposals.respond(pending.id, { decision: 'add', keys: { key: 'fixture-private-key' } })
  expect(addProposal).toHaveBeenCalledWith(pending.id, expect.objectContaining({ name: 'Sample' }), { key: 'fixture-private-key' })
  await expect(reply).resolves.toStrictEqual({ outcome: 'added', toolId: 'sample' })
  expect(JSON.stringify(proposals.list())).not.toContain('fixture-private-key')
})

test('keeps a program’s key in the declared environment field', async () => {
  const { proposals, addProposal } = fixture()
  const program = { kind: 'tool', name: 'Sample', command: 'node', args: ['fixture.mjs'], signIn: 'key' }
  expect(() => setupDraft(program)).toThrow()
  const reply = proposals.propose(caller, { ...program, keyFields: ['SAMPLE_TOKEN'] })
  const [pending] = proposals.list()
  await proposals.respond(pending.id, { decision: 'add', keys: { 'env:SAMPLE_TOKEN': 'fixture-private-key' } })
  expect(addProposal).toHaveBeenCalledWith(pending.id, expect.objectContaining({
    kind: 'program', signIn: 'none', env: { SAMPLE_TOKEN: { secret: true } },
  }), { 'env:SAMPLE_TOKEN': 'fixture-private-key' })
  await expect(reply).resolves.toStrictEqual({ outcome: 'added', toolId: 'sample' })
})

test('settles a declined or abandoned proposal without making a connection', async () => {
  const { proposals, addProposal } = fixture()
  const declined = proposals.propose(caller, input)
  await proposals.respond(proposals.list()[0].id, { decision: 'not-now' })
  await expect(declined).resolves.toStrictEqual({ outcome: 'not-now' })
  const controller = new AbortController()
  const abandoned = proposals.propose({ ...caller, signal: controller.signal }, input)
  controller.abort()
  await expect(abandoned).resolves.toStrictEqual({ outcome: 'not-now' })
  expect(proposals.list().every(proposal => proposal.status === 'not-now')).toBe(true)
  expect(addProposal).not.toHaveBeenCalled()
})

test('T-U-21b.4.04 records every imported tool ID in the transcript result and settles the live proposal', async () => {
  const imported: ImportedTool[] = [
    { id: 'sample', name: 'Sample', health: { status: 'not-tried' } },
    { id: 'docs', name: 'Docs', health: { status: 'not-tried' } },
  ]
  const scan = vi.fn(async () => ({ id: 'scan', groups: [] }))
  const importTools = vi.fn(async () => imported)
  const { proposals } = fixture({ scan, import: importTools })
  const reply = proposals.propose(caller, { kind: 'import', source: 'cursor' })
  await vi.waitFor(() => expect(proposals.list()).toHaveLength(1))
  const selection = ['cursor:0', 'cursor:1']
  await proposals.respond(proposals.list()[0].id, { decision: 'import', selection })
  expect(importTools).toHaveBeenCalledWith('scan', selection)
  await expect(reply).resolves.toStrictEqual({ outcome: 'imported', toolIds: ['sample', 'docs'] })
  expect(proposals.list()[0]).toMatchObject({ status: 'added', imported })
})
