// What the write worker (sourceWriteWorker.ts) does for writeWorker.ts: it holds the connectors
// (xlsx, CSV, Markdown folder) of one write action and runs their reads, checks, snapshots,
// prepares, commits and put-backs, so the safe-write steps never hold up the windows. The main
// thread keeps the file holds, the change's journal and the check of what was planned: the worker
// asks it to verify each copy before its swap, and, synchronously, to record each file just
// before it is swapped, so the steps run in exactly the order they do on one thread.
// Nothing here needs Electron or the log, so the worker can load it.
import type { FileSourceDeclaration } from '../../shared/actionSchema'
import { desktopTrashOperations } from './engines/markdownFolder/trash'
import { SourceError, type SourceMessage } from './fileSafety'
import { openFileSource } from './formats'
import { keepParsed, withKeptLog } from './parsedSources'
import { SourceRestoreError, SourceWriteStopped } from './safeWrite'

export interface WriteSource { path: string; source: FileSourceDeclaration; contract: Record<string, unknown>; scratchTrash?: string }
/** A failure as plain data, to send between threads: its kind, code, message and resource ref. */
export interface PlainFailure { kind: 'source' | 'restore' | 'stopped' | 'other'; code?: string; message: string; ref?: SourceMessage; details?: unknown; asked?: number }

export function plainFailure(error: unknown): PlainFailure {
  const e = error as SourceError & { asked?: number }
  const kind = e instanceof SourceWriteStopped ? 'stopped' : e instanceof SourceRestoreError ? 'restore' : e instanceof SourceError ? 'source' : 'other'
  const plain: PlainFailure = { kind, message: String(e?.message ?? e), ...(typeof e?.code === 'string' && { code: e.code }),
    ...(e?.ref && { ref: e.ref }), ...(e?.details !== undefined && { details: e.details }), ...(e?.asked !== undefined && { asked: e.asked }) }
  // Details that can't be sent (a function, say) are left out rather than lose the failure.
  try { structuredClone(plain) } catch { delete plain.details }
  return plain
}

export function fromPlainFailure(plain: PlainFailure): Error {
  const message = plain.ref ?? plain.message
  const details = plain.details as Record<string, unknown> | undefined
  if (plain.kind === 'restore') return new SourceRestoreError(plain.code ?? 'write-failed', message, details)
  if (plain.kind === 'stopped') return new SourceWriteStopped(plain.code ?? 'write-failed', message, details)
  if (plain.kind === 'source') return new SourceError(plain.code ?? 'write-failed', message, details)
  // A system error keeps its code (ENOSPC, EDQUOT), which the runner reports as such.
  return Object.assign(new Error(plain.message), plain.code ? { code: plain.code } : {})
}

/** How the worker reaches the main thread mid-call: `ask` waits for a reply as other work goes on
 *  (verify); `askNow` blocks this thread until the main thread has answered (the journal record
 *  a swap waits for, inside a synchronous commit). */
export interface WriteHost {
  ask(call: number, kind: 'verify', args: unknown[]): Promise<void>
  askNow(call: number, kind: 'beforeSwap' | 'beforeChild', args: unknown[]): void
}
export type WriteRequest =
  | { id: number; open: WriteSource; seed?: { key: string; fp: string; value: unknown; weight: number } }
  | { id: number; session: number; method: string; args: unknown[] }
  | { id: number; session: number; prepared: number; step: 'commit' | 'discard' | 'restore'; hooks?: { beforeSwap: boolean; beforeChild: boolean } }
  | { id: number; close: number }
export type WriteReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: PlainFailure }

type Engine = Record<string, unknown> & { spec(): Record<string, unknown> }
type Prepared = { commit(...hooks: unknown[]): { changed: unknown[]; fitted?: unknown; restore?: () => void }; discard(): void; changed?: unknown; fitted?: unknown }
const sessions = new Map<number, Engine>()
const preparedCopies = new Map<number, { session: number; prepared: Prepared; kept: unknown[]; committed?: boolean; restore?: () => void }>()
let nextSession = 0, nextPrepared = 0
/** What a session hands out: everything a connector does except what only the main thread may. */
export const NOT_SENT = new Set(['spec', 'summary', 'parsedKey', 'prepare', 'write', 'create', 'discoverBytes', 'inspectRows'])

/** A connector for one source, opened as workspaceAction opens it. */
export function openedSource({ path, source, contract, scratchTrash }: WriteSource): Engine {
  const trash = scratchTrash ? desktopTrashOperations(() => ({ files: scratchTrash })) : undefined
  return openFileSource(path, source, contract, undefined, trash) as unknown as Engine
}

/** In the worker: one request, answered once it is done. Never throws. */
export async function runWriteRequest(request: WriteRequest, host: WriteHost): Promise<WriteReply> {
  const { id } = request
  try { return { id, ok: true, value: await run(request, host) } } catch (error) { return { id, ok: false, error: plainFailure(error) } }
}

async function run(request: WriteRequest, host: WriteHost): Promise<unknown> {
  if ('open' in request) {
    if (request.seed) keepParsed(request.seed.key, request.seed.fp, request.seed.value, request.seed.weight)
    const engine = openedSource(request.open)
    const session = ++nextSession
    sessions.set(session, engine)
    const methods = Object.keys(engine).filter(name => typeof engine[name] === 'function' && !NOT_SENT.has(name))
    return { session, spec: engine.spec(), methods, prepares: typeof engine.prepare === 'function', ...('contract' in engine && { contract: engine.contract }) }
  }
  if ('close' in request) {
    sessions.delete(request.close)
    for (const [key, copy] of preparedCopies) if (copy.session === request.close) {
      preparedCopies.delete(key)
      // A copy the runner neither swapped in nor threw away is never left beside the file.
      if (!copy.committed) try { copy.prepared.discard() } catch { /* Swept as a leftover at the next start. */ }
    }
    return null
  }
  const engine = sessions.get(request.session)
  if (!engine) throw new SourceError('write-failed', { key: 'sources:writeWorker.noSession' })
  if ('method' in request) {
    if (request.method === 'prepare') return prepare(request.id, request.session, engine, request.args as [unknown, { plan?: unknown; today?: string; verify: boolean }], host)
    const method = engine[request.method]
    if (typeof method !== 'function' || NOT_SENT.has(request.method)) throw new SourceError('write-failed', { key: 'sources:writeWorker.noMethod' })
    return await (method as (...args: unknown[]) => unknown).apply(engine, request.args)
  }
  const copy = preparedCopies.get(request.prepared)
  if (!copy) throw new SourceError('write-failed', { key: 'sources:writeWorker.noCopy' })
  if (request.step === 'discard') { preparedCopies.delete(request.prepared); copy.prepared.discard(); return null }
  if (request.step === 'restore') {
    if (!copy.restore) throw new SourceError('not-undoable', { key: 'sources:writeWorker.nothingToPutBack' })
    copy.restore()
    return null
  }
  const beforeSwap = request.hooks?.beforeSwap ? (path: string, before: { bytes: Buffer; fp: string }, after: string) =>
    host.askNow(request.id, 'beforeSwap', [path, { bytes: before.bytes, fp: before.fp }, after]) : undefined
  const beforeChild = request.hooks?.beforeChild ? (path: string, before: { bytes: Buffer; fp: string } | null, after: string | null, receipt?: string) =>
    host.askNow(request.id, 'beforeChild', [path, before && { bytes: before.bytes, fp: before.fp }, after, receipt]) : undefined
  copy.committed = true
  const done = copy.prepared.commit(beforeSwap, beforeChild)
  copy.restore = done.restore
  return { changed: done.changed, ...(done.fitted !== undefined && { fitted: done.fitted }), restores: !!done.restore, kept: copy.kept }
}

async function prepare(call: number, session: number, engine: Engine, [steps, { plan, today, verify }]: [unknown, { plan?: unknown; today?: string; verify: boolean }], host: WriteHost) {
  const options = { plan, today, ...(verify && { verify: (after: unknown, ids: unknown, extra: unknown) => host.ask(call, 'verify', [after, ids, extra]) }) }
  // The checked copy, kept here by its fingerprint as the engine keeps it, goes to the main thread
  // only once it has been swapped in (commit).
  const { result: prepared, kept } = await withKeptLog(async () => (engine.prepare as (s: unknown, o: unknown) => Promise<Prepared>)(steps, options))
  const id = ++nextPrepared
  preparedCopies.set(id, { session, prepared, kept })
  return { prepared: id, changed: prepared.changed, ...(prepared.fitted !== undefined && { fitted: prepared.fitted }) }
}
