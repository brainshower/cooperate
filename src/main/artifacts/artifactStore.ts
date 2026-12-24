import { englishT } from '../../shared/i18n'
// =============================================================================
// Artifact store — one folder per artifact under .cooperate/artifacts/, a registry
// beside them, and a copy of each ready version (Requirements §7.1, REQ-005,
// REQ-011, REQ-018). The viewer shows the ready copy, so the agent can keep
// writing the file without the user seeing half-done work.
// =============================================================================

import { createHash, randomBytes } from 'crypto'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import { createJsonStateFile } from '../jsonStateFile'
import {
  ARTIFACT_FILE, ARTIFACT_FOLDER_PATTERN, ARTIFACT_ID_PATTERN, ARTIFACTS_DIR, clampArtifactSize, slugifyLabel,
  type ArtifactErrorCode, type ArtifactKind, type ArtifactRecord, type ArtifactRegistry, type ArtifactSize, type ArtifactSummary,
} from '../../shared/artifacts'
import { PROJECT_DIR } from '../../shared/brandFolders'

export class ArtifactError extends Error {
  constructor(readonly code: ArtifactErrorCode, message: string) { super(message) }
}

const STARTERS: Record<ArtifactKind, string> = {
  jsx: 'export default function Artifact() {\n  return null\n}\n',
  html: '<!doctype html>\n<html>\n  <body></body>\n</html>\n',
}

const LABEL_MAX = 200

export function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function isRecord(value: unknown): value is ArtifactRecord {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.label === 'string' && typeof entry.path === 'string' && (entry.kind === 'jsx' || entry.kind === 'html')
    && (entry.creatorChat === null || typeof entry.creatorChat === 'string')
    && typeof entry.createdAt === 'string' && typeof entry.updatedAt === 'string'
}

function normalizeRecord(entry: ArtifactRecord): ArtifactRecord {
  const size = entry.size && typeof entry.size === 'object' && Number.isFinite(entry.size.width) && Number.isFinite(entry.size.height)
    ? clampArtifactSize(entry.size) : null
  return {
    label: entry.label, path: entry.path, kind: entry.kind, creatorChat: entry.creatorChat,
    createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    readyHash: typeof entry.readyHash === 'string' ? entry.readyHash : null,
    readyAt: typeof entry.readyAt === 'string' ? entry.readyAt : null,
    size,
  }
}

export interface ArtifactStoreOptions {
  workspacePath: string
  clock?: () => number
  logger?: Pick<Console, 'error' | 'warn'>
  /** Six hex digits; tests pin it. */
  randomId?: () => string
  /** Moves a folder (Keep in workspace); tests make it fail half-way. */
  moveFolder?: (from: string, to: string) => Promise<void>
}

export interface MoveFolderFs {
  rename: (from: string, to: string) => Promise<void>
  cp: (from: string, to: string, options: { recursive: true; preserveTimestamps: true; errorOnExist: true; force: false }) => Promise<void>
  rm: (target: string, options: { recursive: true; force: true }) => Promise<void>
}

/** Rename, or copy and remove when the destination is on another volume. Once
 *  the copy is complete the move is done: removing the source is best effort,
 *  so a failure there can never make a roll-back remove the only full copy. */
export async function moveFolder(from: string, to: string, ops: MoveFolderFs = fs, logger: Pick<Console, 'warn'> = console): Promise<void> {
  try { await ops.rename(from, to) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await ops.cp(from, to, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false })
    await ops.rm(from, { recursive: true, force: true }).catch(cleanup => logger.warn('[artifacts] moved, but the old folder could not be removed', from, cleanup))
  }
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Finder leaves this in a folder the user just made in the picker; it does not make the folder "not empty". */
const IGNORED_IN_EMPTY = new Set(['.DS_Store'])

export interface CreateArtifactInput {
  label: string
  folder?: string
  kind?: ArtifactKind
  size?: ArtifactSize | null
  creatorChat: string | null
}

export function createArtifactStore(options: ArtifactStoreOptions) {
  const { workspacePath, clock = Date.now, logger = console } = options
  const randomId = options.randomId ?? (() => randomBytes(3).toString('hex'))
  const root = path.join(workspacePath, ARTIFACTS_DIR)
  const readyDir = path.join(root, '.ready')
  const registry = createJsonStateFile<ArtifactRegistry>({
    filename: 'registry.json', dir: root, defaults: {}, logger,
    normalize(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(englishT('panels:artifactStore.invalidRegistry'))
      return Object.fromEntries(Object.entries(value as Record<string, unknown>)
        .filter((pair): pair is [string, ArtifactRecord] => ARTIFACT_ID_PATTERN.test(pair[0]) && isRecord(pair[1]))
        .map(([id, entry]) => [id, normalizeRecord(entry)]))
    },
  })
  const move = options.moveFolder ?? ((from: string, to: string) => moveFolder(from, to, fs, logger))
  const listeners = new Set<(id: string, removed?: boolean) => void>()
  let queue: Promise<unknown> = Promise.resolve()
  /** Serialize registry writers (REQ-011.6, REQ-018 concurrent writes). */
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task)
    queue = next.catch(() => undefined)
    return next
  }
  const iso = () => new Date(clock()).toISOString()
  const emit = (id: string, removed?: boolean) => { for (const listener of listeners) listener(id, removed) }

  function entries(): ArtifactRegistry { return registry.get() }
  function folderOf(record: ArtifactRecord): string { return path.resolve(workspacePath, record.path) }
  function fileOf(record: ArtifactRecord): string { return path.join(folderOf(record), ARTIFACT_FILE[record.kind]) }
  function readyFile(id: string, record: ArtifactRecord): string { return path.join(readyDir, `${id}.${record.kind}`) }
  function write(id: string, record: ArtifactRecord) {
    registry.setSync({ ...entries(), [id]: record })
  }

  /** The id for an id, a folder path or a folder name (REQ-012.5). A folder
   *  name two artifacts share (a registry from before names were kept unique)
   *  is refused rather than guessed. */
  function resolve(reference: string): string {
    const ref = typeof reference === 'string' ? reference.trim() : ''
    const all = entries()
    if (ref && all[ref]) return ref
    const byPath = Object.entries(all).find(([, record]) => record.path === ref)
    if (byPath) return byPath[0]
    const byName = Object.entries(all).filter(([, record]) => path.basename(record.path) === ref)
    if (byName.length > 1) throw new ArtifactError('bad-args', englishT('panels:artifactStore.ambiguousFolder', { folder: String(ref), detail: String(byName.map(([id]) => id).join(', ')) }))
    if (byName.length === 1) return byName[0][0]
    throw new ArtifactError('not-found', englishT('panels:artifactStore.nameMissing', { name: String(ref || '(empty)') }))
  }

  function isMissing(record: ArtifactRecord): boolean {
    return !fsSync.existsSync(fileOf(record))
  }
  /** Kept in the workspace: anywhere but under .cooperate/artifacts/ (REQ-020). */
  function isKept(record: ArtifactRecord): boolean {
    const relative = path.relative(root, folderOf(record))
    return relative.startsWith('..') || path.isAbsolute(relative)
  }

  /** The record with updatedAt brought up to the file's last change. */
  function get(id: string): ArtifactRecord {
    const record = entries()[id]
    if (!record) throw new ArtifactError('not-found', englishT('panels:artifactStore.artifactMissing', { id: String(id) }))
    try {
      const changed = fsSync.statSync(fileOf(record)).mtimeMs
      if (changed > Date.parse(record.updatedAt) + 1) {
        const next = { ...record, updatedAt: new Date(changed).toISOString() }
        write(id, next)
        return next
      }
    } catch { /* missing: list marks it */ }
    return record
  }

  function summary(id: string, open: boolean): ArtifactSummary {
    const record = get(id)
    return {
      id, label: record.label, folder: record.path, file: path.join(record.path, ARTIFACT_FILE[record.kind]), kind: record.kind,
      creatorChat: record.creatorChat, createdAt: record.createdAt, updatedAt: record.updatedAt,
      ready: record.readyHash !== null, open, kept: isKept(record), ...(isMissing(record) ? { missing: true as const } : {}),
    }
  }

  /** A folder name no artifact uses, wherever it lives (a kept one keeps its
   *  name), and that is free under .cooperate/artifacts/: names address artifacts. */
  function uniqueFolder(base: string): string {
    const taken = new Set(Object.values(entries()).map(record => path.basename(record.path)))
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`
      if (!taken.has(name) && !fsSync.existsSync(path.join(root, name))) return name
    }
  }

  function newId(): string {
    for (let attempt = 0; attempt < 64; attempt++) {
      const id = `art_${randomId()}`
      if (ARTIFACT_ID_PATTERN.test(id) && !entries()[id]) return id
    }
    throw new ArtifactError('write-failed', englishT('panels:artifactStore.idUnavailable'))
  }

  async function create(input: CreateArtifactInput): Promise<{ id: string; record: ArtifactRecord }> {
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (!label) throw new ArtifactError('invalid-label', englishT('panels:artifactStore.labelRequired'))
    if (label.length > LABEL_MAX) throw new ArtifactError('invalid-label', englishT('panels:artifactStore.labelLength', { max: String(LABEL_MAX) }))
    if (input.folder !== undefined && (typeof input.folder !== 'string' || !ARTIFACT_FOLDER_PATTERN.test(input.folder)))
      throw new ArtifactError('invalid-folder', englishT('panels:artifactStore.invalidFolderName'))
    const kind = input.kind ?? 'jsx'
    if (kind !== 'jsx' && kind !== 'html') throw new ArtifactError('invalid-kind', englishT('panels:artifactStore.invalidKind'))
    return serial(async () => {
      const folder = uniqueFolder(input.folder ?? slugifyLabel(label))
      const absolute = path.join(root, folder)
      const id = newId()
      const now = iso()
      const record: ArtifactRecord = {
        label, path: path.relative(workspacePath, absolute).split(path.sep).join('/'), kind, creatorChat: input.creatorChat,
        createdAt: now, updatedAt: now, readyHash: null, readyAt: null, size: input.size ? clampArtifactSize(input.size) : null,
      }
      try {
        await fs.mkdir(absolute, { recursive: true })
        await fs.writeFile(path.join(absolute, ARTIFACT_FILE[kind]), STARTERS[kind], { flag: 'wx' })
        const written = (await fs.stat(path.join(absolute, ARTIFACT_FILE[kind]))).mtimeMs
        record.updatedAt = record.createdAt = new Date(Math.max(written, clock())).toISOString()
        write(id, record)
      } catch (error) {
        await fs.rm(absolute, { recursive: true, force: true }).catch(() => undefined)
        logger.error('[artifacts] create failed', error)
        throw new ArtifactError('write-failed', englishT('panels:artifactStore.writeFailed', { detail: String(error instanceof Error ? error.message : String(error)) }))
      }
      emit(id)
      return { id, record }
    })
  }

  async function currentText(id: string): Promise<string> {
    const record = get(id)
    try { return await fs.readFile(fileOf(record), 'utf8') }
    catch { throw new ArtifactError('not-found', englishT('panels:artifactStore.fileMissing', { file: String(record.path) })) }
  }

  /** Mark the current file the ready version (REQ-005). */
  async function markReady(id: string): Promise<ArtifactRecord> {
    const text = await currentText(id)
    return serial(async () => {
      const record = get(id)
      try {
        await fs.mkdir(readyDir, { recursive: true })
        await fs.writeFile(readyFile(id, record), text)
      } catch (error) {
        throw new ArtifactError('write-failed', englishT('panels:artifactStore.saveReadyFailed', { detail: String(error instanceof Error ? error.message : String(error)) }))
      }
      const next = { ...get(id), readyHash: hashText(text), readyAt: iso() }
      write(id, next)
      emit(id)
      return next
    })
  }

  /** Mark ready only when the file differs from the ready version. */
  async function markReadyIfChanged(id: string): Promise<boolean> {
    const record = entries()[id]
    if (!record || isMissing(record)) return false
    const text = await fs.readFile(fileOf(record), 'utf8').catch(() => null)
    if (text === null || hashText(text) === record.readyHash) return false
    await markReady(id)
    return true
  }

  /** The ready version's text, or null when there is none (writing state). */
  async function readyText(id: string): Promise<{ text: string; hash: string; at: string } | null> {
    const record = get(id)
    if (!record.readyHash) return null
    const text = await fs.readFile(readyFile(id, record), 'utf8').catch(() => null)
    if (text !== null && hashText(text) === record.readyHash) return { text, hash: record.readyHash, at: record.readyAt ?? record.updatedAt }
    // The copy is gone or edited by hand: fall back to the file when it still matches.
    const current = await fs.readFile(fileOf(record), 'utf8').catch(() => null)
    return current !== null && hashText(current) === record.readyHash ? { text: current, hash: record.readyHash, at: record.readyAt ?? record.updatedAt } : null
  }

  async function rename(id: string, label: string): Promise<ArtifactRecord> {
    const trimmed = typeof label === 'string' ? label.trim() : ''
    if (!trimmed) throw new ArtifactError('invalid-label', englishT('panels:artifactStore.labelRequired'))
    if (trimmed.length > LABEL_MAX) throw new ArtifactError('invalid-label', englishT('panels:artifactStore.labelLength', { max: String(LABEL_MAX) }))
    const renamed = await serial(async () => {
      const record = entries()[id]
      if (!record) throw new ArtifactError('not-found', englishT('panels:artifactStore.artifactMissing', { id: String(id) }))
      const next = { ...record, label: trimmed }
      write(id, next)
      emit(id)
      return next
    })
    return followLabel(id, renamed)
  }

  /** A kept artifact's folder follows its label (Matt, 2026-11-14): relabelled "Q3 revenue",
   *  its folder becomes q3-revenue beside where it was, numbered past a name already there,
   *  through the same move as Move…. A folder already named for it (or numbered from a clash)
   *  stays; one still under .cooperate/artifacts/ is left as it is. A move that fails leaves the
   *  folder where it was; the new label stands. */
  async function followLabel(id: string, renamed: ArtifactRecord): Promise<ArtifactRecord> {
    const record = entries()[id]
    if (!record || !isKept(record) || isMissing(record)) return renamed
    const wanted = slugifyLabel(record.label)
    const current = path.basename(folderOf(record))
    if (current === wanted || new RegExp(`^${wanted}-\\d+$`).test(current)) return record
    const parent = path.dirname(folderOf(record))
    let name = wanted
    for (let number = 2; await fs.lstat(path.join(parent, name)).then(() => true, () => false); number += 1) name = `${wanted}-${number}`
    try { return await relocate(id, path.join(parent, name)) }
    catch (error) {
      logger.warn(`[artifacts] ${id} was relabelled, but its folder could not follow`, error)
      return entries()[id] ?? renamed
    }
  }

  /** The real path of `target`, through its nearest existing ancestor (the rest may not exist yet). */
  async function realTarget(target: string): Promise<string> {
    const rest: string[] = []
    for (let current = target; ; current = path.dirname(current)) {
      try { return path.join(await fs.realpath(current), ...rest) }
      catch { if (path.dirname(current) === current) return target; rest.unshift(path.basename(current)) }
    }
  }
  /** How paths under `folder` compare: lower-cased where the disk ignores letter
   *  case (the same folder answers to its name in other case), else as they are. */
  async function caseFolding(folder: string): Promise<(value: string) => string> {
    const flipped = folder.replace(/[a-z]/gi, letter => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase())
    if (flipped === folder) return value => value
    const [here, there] = await Promise.all([fs.stat(folder), fs.stat(flipped).catch(() => null)])
    return there && there.ino === here.ino && there.dev === here.dev ? value => value.toLowerCase() : value => value
  }
  function within(parent: string, child: string): boolean {
    const relative = path.relative(parent, child)
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  }

  /** Keep in workspace / Move (REQ-020): move the artifact's folder to `destination`
   *  (absolute, or relative to the workspace), a folder inside the workspace that
   *  is empty or does not exist. The id, the file and updatedAt stay as they are. */
  async function relocate(id: string, destination: string): Promise<ArtifactRecord> {
    if (typeof destination !== 'string' || !destination.trim()) throw new ArtifactError('bad-args', englishT('panels:artifactStore.chooseFolder'))
    return serial(async () => {
      const record = entries()[id]
      if (!record) throw new ArtifactError('not-found', englishT('panels:artifactStore.artifactMissing', { id: String(id) }))
      const from = folderOf(record)
      if (isMissing(record)) throw new ArtifactError('not-found', englishT('panels:artifactStore.sourceFolderMissing', { folder: String(record.path) }))
      const to = path.resolve(workspacePath, destination.trim())
      // Decided on real paths only: a symlink cannot lead out of the workspace or into
      // .cate, and a workspace opened through a symlink still matches a picked folder
      // that comes back resolved.
      const [realWorkspace, realTo, realFrom] = await Promise.all([realTarget(workspacePath), realTarget(to), realTarget(from)])
      const relative = path.relative(realWorkspace, realTo)
      if (relative === '') throw new ArtifactError('workspace-root', englishT('panels:artifactStore.privateFolderRequired'))
      if (!within(realWorkspace, realTo)) throw new ArtifactError('outside-workspace', englishT('panels:artifactStore.folderInsideWorkspace'))
      if (relative.split(path.sep)[0] === PROJECT_DIR) throw new ArtifactError('inside-cate', englishT('panels:artifactStore.folderInsideReserved', { folder: String(PROJECT_DIR) }))
      if (realTo === realFrom) throw new ArtifactError('same-folder', englishT('panels:artifactStore.alreadyInFolder'))
      if (within(realFrom, realTo)) throw new ArtifactError('inside-itself', englishT('panels:artifactStore.folderInsideArtifact'))
      // Nested artifact folders: deleting the outer one would take the inner one with it (REQ-021.4).
      const others = await Promise.all(Object.entries(entries()).filter(([other]) => other !== id).map(([, other]) => realTarget(folderOf(other))))
      if (others.some(other => other === realTo || within(other, realTo) || within(realTo, other)))
        throw new ArtifactError('other-artifact', englishT('panels:artifactStore.overlappingArtifactFolder'))
      let existed = false
      try {
        const stat = await fs.lstat(to)
        existed = true
        // A file (or a link to one) is not a folder; a link to a folder is refused as not empty.
        const kind = stat.isSymbolicLink() ? await fs.stat(to).catch(() => null) : stat
        if (kind && !kind.isDirectory()) throw new ArtifactError('not-a-folder', englishT('panels:artifactStore.folderIsFile'))
        if (!stat.isDirectory() || (await fs.readdir(to)).some(name => !IGNORED_IN_EMPTY.has(name))) throw new ArtifactError('not-empty', englishT('panels:artifactStore.folderMustBeEmpty'))
      } catch (error) {
        if (error instanceof ArtifactError) throw error
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ArtifactError('move-failed', englishT('panels:artifactStore.folderUnreadable', { detail: String(reason(error)) }))
      }
      const next = { ...record, path: relative.split(path.sep).join('/') }
      let moved = false
      try {
        await fs.mkdir(path.dirname(to), { recursive: true })
        // The (empty) destination goes, so the move is one rename of the whole folder.
        if (existed) await fs.rm(to, { recursive: true, force: true })
        await move(from, to)
        moved = true
        write(id, next)
      } catch (error) {
        // Roll back: the artifact stays (or goes back) where it was, and nothing half-moved is left behind.
        try {
          if (moved) {
            // The whole folder landed: bring it back, over anything a best-effort clean-up left.
            await fs.rm(from, { recursive: true, force: true })
            await move(to, from)
          } else if (fsSync.existsSync(fileOf(record))) await fs.rm(to, { recursive: true, force: true })
          else await move(to, from)
          if (existed) await fs.mkdir(to, { recursive: true })
        } catch (rollbackError) { logger.error('[artifacts] could not undo a failed move', rollbackError) }
        throw new ArtifactError('move-failed', englishT('panels:artifactStore.moveFailed', { detail: String(reason(error)) }))
      }
      emit(id)
      return next
    })
  }

  /** Delete (REQ-021): the artifact's own folder, its registry entry and its ready
   *  copy. Only ever called for the user; no host operation reaches it.
   *  `folderLeft`: a kept folder that no longer holds the artifact's file is not
   *  the artifact's to remove; the entry goes and the folder stays as it is. */
  async function remove(id: string): Promise<{ folderLeft: boolean }> {
    return serial(async () => {
      let folderLeft = false
      const record = entries()[id]
      if (!record) throw new ArtifactError('not-found', englishT('panels:artifactStore.artifactMissing', { id: String(id) }))
      const folder = folderOf(record)
      try {
        const stat = await fs.lstat(folder).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
        if (stat) {
          // The registry can be edited by hand (and by anything that writes workspace
          // files), so the folder must look like this artifact's own: a folder of its
          // own under .cooperate/artifacts/, or a kept folder that holds the artifact's file;
          // never the workspace, anything else in .cate, anything in .git, anything
          // reached through a symlink out of the workspace, or a folder that holds
          // another artifact's folder.
          // Real paths throughout, so a registry path that spells a folder in other
          // letter case (one folder, on a disk that ignores case) is seen as that
          // folder. A folder that is itself a symlink is judged as the link, which
          // is all rm removes. Where the disk ignores case, names are compared so too.
          const [realWorkspace, realParent] = await Promise.all([fs.realpath(workspacePath), fs.realpath(path.dirname(folder))])
          const fold = await caseFolding(realWorkspace)
          const real = fold(stat.isSymbolicLink() ? path.join(realParent, path.basename(folder)) : await fs.realpath(folder))
          const relative = path.relative(fold(realWorkspace), real).split(path.sep).join('/')
          const inCate = relative === PROJECT_DIR || relative.startsWith(`${PROJECT_DIR}/`)
          // An artifact's own scratch folder: a folder (never a file) directly under .cooperate/artifacts/.
          const scratch = path.posix.dirname(relative) === ARTIFACTS_DIR && !path.posix.basename(relative).startsWith('.') && (stat.isDirectory() || stat.isSymbolicLink())
          const ownFile = fsSync.existsSync(path.join(folder, ARTIFACT_FILE[record.kind]))
          // Another artifact's folder is taken both ways, where it leads and as the
          // path itself, so two entries on one linked folder are seen to share it.
          const others = (await Promise.all(Object.entries(entries()).filter(([other]) => other !== id).map(([, other]) => folderOf(other))
            .flatMap(other => [realTarget(other), realTarget(path.dirname(other)).then(parent => path.join(parent, path.basename(other)))]))).map(fold)
          if (!within(fold(realWorkspace), real) || relative.split('/').includes('.git') || (inCate && !scratch)
            || others.some(other => other === real || within(real, other)))
            throw new Error(englishT('panels:artifactStore.folderCannotBeOwned', { folder: String(record.path) }))
          // A kept folder without the artifact's file (removed by hand, or a path edited
          // to name some other folder): nothing in it is the artifact's, so it stays.
          if (!inCate && !ownFile) folderLeft = true
          // rm unlinks a symlink (the folder itself, or one inside it) and never follows it.
          else await fs.rm(folder, { recursive: true, force: true })
        }
      } catch (error) {
        throw new ArtifactError('delete-failed', englishT('panels:artifactStore.deleteFailed', { detail: String(reason(error)) }))
      }
      await fs.rm(readyFile(id, record), { force: true }).catch(() => undefined)
      const { [id]: _removed, ...rest } = entries()
      registry.setSync(rest)
      emit(id, true)
      return { folderLeft }
    })
  }

  /** A new chat takes the artifact over after its creator chat was deleted
   *  (REQ-024.3). `stillThere` is asked, in turn with other writers, whether
   *  the current creator chat still exists: then it stays, and is returned. */
  async function setCreatorChat(id: string, actorId: string | null, stillThere?: (current: string) => Promise<boolean>): Promise<ArtifactRecord> {
    return serial(async () => {
      const record = entries()[id]
      if (!record) throw new ArtifactError('not-found', englishT('panels:artifactStore.artifactMissing', { id: String(id) }))
      if (record.creatorChat === actorId) return record
      if (record.creatorChat && stillThere && await stillThere(record.creatorChat)) return record
      const next = { ...record, creatorChat: actorId }
      write(id, next)
      emit(id)
      return next
    })
  }

  async function setSize(id: string, size: ArtifactSize): Promise<void> {
    await serial(async () => {
      const record = entries()[id]
      if (!record) return
      const next = clampArtifactSize(size)
      if (record.size?.width === next.width && record.size?.height === next.height) return
      write(id, { ...record, size: next })
    })
  }

  /** The artifact whose file is `absolutePath`, if any. */
  function findByFile(absolutePath: string): string | undefined {
    const target = path.resolve(absolutePath)
    return Object.entries(entries()).find(([, record]) => fileOf(record) === target)?.[0]
  }

  return {
    root, workspacePath,
    load: () => registry.load(),
    ids: () => Object.keys(entries()),
    has: (id: string) => !!entries()[id],
    resolve, get, summary, create, currentText, markReady, markReadyIfChanged, readyText, rename, setSize, findByFile,
    relocate, remove, setCreatorChat,
    isKept: (id: string) => isKept(get(id)),
    filePath: (id: string) => fileOf(get(id)),
    isMissing: (id: string) => isMissing(get(id)),
    subscribe(listener: (id: string, removed?: boolean) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async close() { await queue.catch(() => undefined); registry.stopWatching(); registry.flushPendingWritesSync(); listeners.clear() },
  }
}
export type ArtifactStore = ReturnType<typeof createArtifactStore>
