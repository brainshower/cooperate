// What a source engine parsed, kept by the file's fingerprint (the SHA-256 of its whole content),
// so the same bytes are parsed once however many reads, checks and snapshots ask for them.
//
// Never served for different bytes: every read hashes the file, as before, and looks the result
// up by that hash. The one shortcut is for reads that are only shown (forDisplay): there, a file
// whose signature (device, inode, size, modified and changed times) is the same as at its last
// full read is taken to have the same fingerprint, so it is neither read nor hashed. A signature
// counts only when its times were more than RACY_MS old at that read, so a change within the
// file system's clock tick is never missed; changing a file always moves its changed time. Reads
// that check a write (before the swap, the landed check, undo) always read and hash the file.
import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync, statSync } from 'node:fs'
import { readOnce, SourceError, target } from './fileSafety'

/** How old a file's times must be before its signature stands for its content. */
export const RACY_MS = 3_000
/** At most this much is kept: weight is about one per record, and entries count once each. Each
 *  key (an engine, a file and its contract) keeps at most `perKey` versions: the file as it is,
 *  and as it was before the last write, for an undo. */
export const PARSED_LIMIT = { weight: 600_000, entries: 128, perKey: 2 }
const SEEN_LIMIT = 50_000

interface Seen { signature: string; fp: string; trusted: boolean }
const seenFiles = new Map<string, Seen>()
type Kept = { value: unknown; weight: number }
const kept = new Map<string, Kept>()
const versions = new Map<string, string[]>()
const parsing = new Map<string, Promise<unknown>>()
let keptWeight = 0
const counts = { parsed: 0, reused: 0, unread: 0 }

// A write in the write worker (writeWorker.ts) swaps files while this thread goes on: a Markdown
// folder's pages one by one. A read that takes no hold (the watcher's, a band's) may land between
// two of them, so nothing read while a swap is under way, or parsed from bytes read before one
// that has since run, is kept: only the folder as it was before the write, or after it.
const writes = new Map<string, { active: number; started: number }>()
const place = (path: string) => { try { return realpathSync(path) } catch { return path } }
/** A swap (or its putting back) of this file or folder is under way off this thread. */
export function swapStarted(path: string) {
  const at = place(path), write = writes.get(at) ?? { active: 0, started: 0 }
  write.active++; write.started++
  writes.set(at, write)
}
export function swapEnded(path: string) { const write = writes.get(place(path)); if (write) write.active = Math.max(0, write.active - 1) }
/** Whether a swap of this file or folder is under way off this thread now. */
export const swapping = (path: string) => !!writes.get(place(path))?.active
/** Where the file stands: -1 while a swap is under way, else how many have started. */
export function swapMark(path: string) { const write = writes.get(place(path)); return write?.active ? -1 : write?.started ?? 0 }
/** Whether bytes read at `mark` may still be kept: no swap under way then, nor started since. */
export const settledSince = (path: string, mark: number) => mark !== -1 && swapMark(path) === mark

const display = new AsyncLocalStorage<boolean>()
/** Run `work` as a read that is only shown: an unchanged file signature may stand for the file. */
export function forDisplay<T>(work: () => T): T { return display.run(true, work) }
/** Run `work` as a read that checks something: every file is read and hashed. */
export function forChecking<T>(work: () => T): T { return display.run(false, work) }
export const displaying = () => display.getStore() === true

/** The file's signature now, or undefined when it can't be looked at. */
export function signatureOf(path: string): string | undefined {
  try {
    const info = statSync(path, { bigint: true })
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch { return undefined }
}

/** Remember what a full read found, with the file's signature as the read began: so a display
 *  read can trust that signature next time. The signature is never newer than the bytes (it was
 *  taken first), so a change during the read leaves a signature that no longer matches. It counts
 *  only if the file had settled by then. */
export function noteRead(path: string, fp: string, signature: NonNullable<ReturnType<typeof readOnce>['signature']>) {
  seenFiles.delete(path)
  const now = BigInt(Date.now()) * 1_000_000n, racy = BigInt(RACY_MS) * 1_000_000n
  const seen = { signature: signature.text, fp, trusted: now - signature.mtimeNs > racy && now - signature.ctimeNs > racy }
  seenFiles.set(path, seen)
  seenLog?.push([path, seen])
  if (seenFiles.size > SEEN_LIMIT) seenFiles.delete(seenFiles.keys().next().value!)
}

type SeenFile = [path: string, seen: Seen]
let seenLog: SeenFile[] | undefined
/** What `work` read in full, to pass on to another thread (the parse worker). */
export async function withSeenLog<T>(work: () => Promise<T>): Promise<{ result: T; seen: SeenFile[] }> {
  const log: SeenFile[] = []
  seenLog = log
  try { return { result: await work(), seen: log } } finally { seenLog = undefined }
}
/** What another thread read in full: a display read here may trust those signatures too. */
export function noteSeen(seen: SeenFile[]) {
  for (const [path, entry] of seen) {
    seenFiles.delete(path)
    seenFiles.set(path, entry)
  }
  while (seenFiles.size > SEEN_LIMIT) seenFiles.delete(seenFiles.keys().next().value!)
}

/** The fingerprint a display read may use without reading the file, when its signature is unchanged. */
export function trustedFingerprint(path: string): string | undefined {
  if (!displaying()) return
  const seen = seenFiles.get(path)
  if (!seen?.trusted) return
  return signatureOf(path) === seen.signature ? seen.fp : undefined
}

/** readOnce, noting the file's signature with its fingerprint. */
export function readNoted(path: string) {
  const read = readOnce(path)
  noteRead(read.path, read.fp, read.signature)
  return read
}

const id = (key: string, fp: string) => key + '\0' + fp
function take(key: string, fp: string): Kept | undefined {
  const at = id(key, fp), hit = kept.get(at)
  if (!hit) return
  kept.delete(at); kept.set(at, hit)
  counts.reused++
  return hit
}
function drop(at: string) {
  const entry = kept.get(at)
  if (!entry) return
  kept.delete(at)
  keptWeight -= entry.weight
  const [key, fp] = at.split('\0')
  const left = versions.get(key)?.filter(other => other !== fp)
  if (left?.length) versions.set(key, left)
  else versions.delete(key)
}
function keep(key: string, fp: string, entry: Kept) {
  const at = id(key, fp)
  drop(at)
  if (entry.weight > PARSED_LIMIT.weight) return
  kept.set(at, entry)
  keptWeight += entry.weight
  versions.set(key, [...versions.get(key) ?? [], fp])
  while (versions.get(key)!.length > PARSED_LIMIT.perKey) drop(id(key, versions.get(key)![0]!))
  while (keptWeight > PARSED_LIMIT.weight || kept.size > PARSED_LIMIT.entries) drop(kept.keys().next().value!)
}
type KeptCopy = { key: string; fp: string; value: unknown; weight: number }
let keptLog: KeptCopy[] | undefined
/** What `work` kept with keepParsed (a write's checked copy), to pass on to another thread once
 *  the copy is swapped in. */
export async function withKeptLog<T>(work: () => Promise<T>): Promise<{ result: T; kept: KeptCopy[] }> {
  const log: KeptCopy[] = []
  keptLog = log
  try { return { result: await work(), kept: log } } finally { keptLog = undefined }
}
const answer = <T>(fp: string, entry: Kept): { fp: string; value: T } => ({ fp, value: entry.value as T })

/** The latest version kept under `key`, to hand to another thread (the write worker), which uses
 *  it only for a file it reads with exactly these bytes. */
export function latestParsed(key: string): { key: string; fp: string; value: unknown; weight: number } | undefined {
  const fp = versions.get(key)?.at(-1)
  const entry = fp === undefined ? undefined : kept.get(id(key, fp))
  return entry && fp !== undefined ? { key, fp, value: entry.value, weight: entry.weight } : undefined
}

/** Whether what these bytes parse to under `key` is kept. */
export const isParsed = (key: string, fp: string) => kept.has(id(key, fp))

/** Keep what these exact bytes parse to, as read back from a file CoOperate wrote: the next read
 *  of a file with this fingerprint uses it. */
export function keepParsed<T>(key: string, fp: string, value: T, weight: number) {
  keep(key, fp, { value, weight: Math.max(1, weight) })
  keptLog?.push({ key, fp, value, weight })
}

/** What the file at `path` parses to, under `key` (the engine, the file and its contract): read
 *  and hashed (or, for display, its signature checked), then parsed only if these bytes weren't. */
export function parsedSource<T>(path: string, key: string, parse: (bytes: Buffer) => T, weigh: (value: T) => number): { fp: string; value: T } {
  const known = trustedFingerprint(target(path))
  const early = known && take(key, known)
  if (known && early) { counts.unread++; return answer(known, early) }
  const mark = swapMark(path)
  const read = readNoted(path)
  const hit = take(key, read.fp)
  if (hit) return answer(read.fp, hit)
  // A refusal isn't kept: the next read parses again (sourceIssue keeps a file's problem itself).
  counts.parsed++
  const value = parse(read.bytes)
  if (settledSince(path, mark)) keep(key, read.fp, { value, weight: Math.max(1, weigh(value)) })
  return { fp: read.fp, value }
}

/** parsedSource for an engine whose parse is asynchronous. Concurrent reads of the same bytes
 *  share one parse. */
export async function parsedSourceAsync<T>(path: string, key: string, parse: (bytes: Buffer) => Promise<T>, weigh: (value: T) => number): Promise<{ fp: string; value: T }> {
  const known = trustedFingerprint(target(path))
  const early = known && take(key, known)
  if (known && early) { counts.unread++; return answer(known, early) }
  const mark = swapMark(path)
  const read = readNoted(path)
  const hit = take(key, read.fp)
  if (hit) return answer(read.fp, hit)
  const at = id(key, read.fp)
  let job = parsing.get(at) as Promise<T> | undefined
  if (!job) {
    counts.parsed++
    job = parse(read.bytes).then(value => {
      if (settledSince(path, mark)) keep(key, read.fp, { value, weight: Math.max(1, weigh(value)) })
      return value
    }).finally(() => parsing.delete(at))
    parsing.set(at, job)
  }
  return { fp: read.fp, value: await job }
}

/** What a source made of several files (at `path`) parses to, under `key`. `trusted` is its
 *  fingerprint when a display read could take it from unchanged signatures; `read` reads it in full. */
export function parsedWith<T>(path: string, key: string, trusted: string | undefined, read: () => { fp: string; parse: () => T }, weigh: (value: T) => number): { fp: string; value: T } {
  const early = trusted && take(key, trusted)
  if (trusted && early) { counts.unread++; return answer(trusted, early) }
  const mark = swapMark(path)
  const state = read()
  const hit = take(key, state.fp)
  if (hit) return answer(state.fp, hit)
  counts.parsed++
  const value = state.parse()
  if (settledSince(path, mark)) keep(key, state.fp, { value, weight: Math.max(1, weigh(value)) })
  return { fp: state.fp, value }
}

/** A source error as plain data, to keep or to send between threads, and back. */
export const plainError = (error: SourceError) => ({ code: error.code, message: error.message, ref: error.ref, details: error.details })
export const fromPlainError = (error: ReturnType<typeof plainError>) => new SourceError(error.code, error.ref ?? error.message, error.details)

/** Forget everything kept (tests, and the parse worker after each job). */
export function forgetParsedSources() {
  kept.clear(); versions.clear(); seenFiles.clear(); parsing.clear(); keptWeight = 0
  counts.parsed = 0; counts.reused = 0; counts.unread = 0
}
/** How often bytes were parsed, reused, or not even read (tests). */
export const parsedSourceCounts = () => ({ ...counts, kept: kept.size, weight: keptWeight })
