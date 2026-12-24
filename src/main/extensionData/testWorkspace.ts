// Test support: a real temporary workspace folder with fixture extensions.
// Used only by the tests of this folder.

import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { expect } from 'vitest'
import { declarationOf, NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { isRefusal, type DataRefusal } from '../../shared/extensionData'
import { localItemFs, type ItemFs } from './itemFs'
import type { DataCaller, ExtensionCatalogue, KnownExtension, WorkspaceItems, WorkspaceItemsOptions } from './types'
import { createWorkspaceItems } from './workspaceItems'

export const AGENT = { kind: 'agent', id: 'agent:vendor-renewal-prep', name: 'Vendor renewal prep' } as const satisfies DataCaller
export const OTHER_AGENT = { kind: 'agent', id: 'agent:contract-review', name: 'Contract review' } as const satisfies DataCaller
export const USER = { kind: 'user' } as const satisfies DataCaller

/** What the CLI adds to a data command when it is about to print rows for reading (never with `--json`). */
export const READING = { withLabels: true } as const

/** The format-2 fixture's upgrade: every note gains a due date. */
export const NOTES_UPGRADE = `export function upgrade(fromVersion, item) {
  if (fromVersion !== 1) throw new Error('unexpected format ' + fromVersion)
  return { ...item, records: item.records.map(record => record.kind === 'note' ? { ...record, fields: { ...record.fields, due: '2026-12-01' } } : record) }
}
`

export interface KnownOptions { version?: number; installed?: boolean; serverBacked?: boolean; upgradeSource?: string | null }

export function knownExtension(manifest: unknown, options: KnownOptions = {}): KnownExtension {
  const declaration = declarationOf(manifest)
  return {
    id: declaration.id, name: declaration.name, version: options.version ?? 1, installed: options.installed ?? true,
    serverBacked: options.serverBacked ?? !!declaration.server, declaration,
    readUpgradeSource: async () => options.upgradeSource ?? null,
  }
}

export interface TestCatalogue extends ExtensionCatalogue {
  /** Install or replace. */
  put(extension: KnownExtension): void
  /** Remove: the declaration is kept. */
  remove(id: string): void
  /** Forget entirely. */
  forget(id: string): void
}

export function testCatalogue(extensions: KnownExtension[]): TestCatalogue {
  const known = new Map(extensions.map(extension => [extension.id, extension]))
  return {
    get: id => known.get(id),
    find: reference => known.get(reference) ?? [...known.values()].find(extension => extension.name === reference),
    list: () => [...known.values()],
    put: extension => { known.set(extension.id, extension) },
    remove: id => { const extension = known.get(id); if (extension) known.set(id, { ...extension, installed: false }) },
    forget: id => { known.delete(id) },
  }
}

export interface TestWorkspace {
  dir: string
  fs: ItemFs
  extensions: TestCatalogue
  items: WorkspaceItems
  /** Items `data new` asked to open. */
  opened: string[]
  /** `data join` requests made. */
  joins: Array<{ item: string; agent: string; narrative: string }>
  /** Close this one and open the same folder again, as after a restart. */
  reopen(options?: Partial<WorkspaceItemsOptions>): Promise<WorkspaceItems>
  path(...parts: string[]): string
  read(...parts: string[]): Promise<string>
  exists(...parts: string[]): Promise<boolean>
}

const workspaces: Array<{ dir: string; current: WorkspaceItems }> = []

export async function openWorkspace(extensions: KnownExtension[] = [knownExtension(NOTES_MANIFEST)], options: Partial<WorkspaceItemsOptions> & { load?: boolean } = {}): Promise<TestWorkspace> {
  const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'extension-data-')))
  const fs = options.fs ?? localItemFs()
  const catalogue = testCatalogue(extensions)
  const opened: string[] = []
  const joins: TestWorkspace['joins'] = []
  const make = (extra: Partial<WorkspaceItemsOptions> = {}): WorkspaceItems => createWorkspaceItems({
    workspacePath: dir, fs, extensions: catalogue, logger: { warn: () => undefined, error: () => undefined }, rescanMs: 200,
    openItem: async itemId => { opened.push(itemId) },
    requestJoin: async (item, agent, narrative) => {
      const existing = joins.findIndex(join => join.item === item.id && join.agent === agent.id)
      if (existing !== -1) return { requestId: `int_${existing}`, existing: true }
      joins.push({ item: item.id, agent: agent.id, narrative })
      return { requestId: `int_${joins.length - 1}` }
    },
    ...options, ...extra,
  })
  const handle = { dir, current: make() }
  workspaces.push(handle)
  if (options.load !== false) await handle.current.load()
  const workspace: TestWorkspace = {
    dir, fs, extensions: catalogue, items: handle.current, opened, joins,
    async reopen(extra) {
      await handle.current.close()
      handle.current = make(extra)
      workspace.items = handle.current
      await handle.current.load()
      return handle.current
    },
    path: (...parts) => path.join(dir, ...parts),
    read: (...parts) => fsp.readFile(path.join(dir, ...parts), 'utf8'),
    exists: (...parts) => fsp.stat(path.join(dir, ...parts)).then(() => true, () => false),
  }
  return workspace
}

/** Close every workspace a test opened and delete its folder. Call from `afterEach`. */
export async function closeWorkspaces(): Promise<void> {
  for (const { dir, current } of workspaces.splice(0)) {
    await current.close()
    await fsp.chmod(dir, 0o755).catch(() => undefined)
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

/** The result of a command that must succeed. */
export function done<T = Record<string, any>>(result: unknown): T { // eslint-disable-line @typescript-eslint/no-explicit-any
  expect(isRefusal(result) ? result : null, 'the command was refused').toBeNull()
  return result as T
}

/** The refusal of a command that must be refused. */
export function refusedWith(result: unknown, code: string): DataRefusal {
  expect(result).toMatchObject({ ok: false, code })
  return result as DataRefusal
}

/** A board made by the agent, which so controls it. */
export async function newBoard(workspace: TestWorkspace, name = 'Vendor renewal', caller: DataCaller = AGENT): Promise<string> {
  return done(await workspace.items.run(caller, 'new', { extension: 'notes-fixture', name })).item.id as string
}

export async function addNote(workspace: TestWorkspace, item: string, body: string, set: Record<string, unknown> = {}, caller: DataCaller = AGENT): Promise<string> {
  return done(await workspace.items.run(caller, 'add', { item, kind: 'note', set: { x: 10, y: 10, ...set }, body })).record.id as string
}

export async function addGroup(workspace: TestWorkspace, item: string, name: string, caller: DataCaller = AGENT): Promise<string> {
  return done(await workspace.items.run(caller, 'add', { item, kind: 'group', set: { name } })).record.id as string
}

/** Every file under a folder with its content, so "nothing changed" can be checked exactly. */
export async function folderSnapshot(folder: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else files[path.relative(folder, full)] = await fsp.readFile(full, 'utf8')
    }
  }
  await walk(folder)
  return files
}

export const until = async (check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<number> => {
  const started = Date.now()
  while (!(await check())) {
    // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture reports a failed wait to the test runner
    if (Date.now() - started > timeoutMs) throw new Error(`not true within ${timeoutMs} ms`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return Date.now() - started
}
