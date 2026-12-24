import { shiftReadMarksAfterRemoval } from './readMark'
import fs from 'fs/promises'
import path from 'path'
import { createStoreLifecycle } from './storeLifecycle'
import { parse, stringify } from 'yaml'
import type { BoardConfig, BoardEventInput, CardRecord, CardSummary } from '../../shared/boards'
import { writeTextAtomic } from '../writeJsonAtomic'
import { quarantineCorruptFile } from '../quarantineCorruptFile'
import { KeyedLock } from '../keyedLock'
import { parseCard, readCardFrontmatter, serializeCard } from './nodeFile'
import { appendHistory, historyAppendPath } from './history'
import { requireBoardPath } from './paths'
import { commitFiles } from './transaction'
import { badArgs, BoardError } from './errors'

export type BoardLogger = Pick<Console, 'error' | 'warn'>
export function parseBoard(text: string): BoardConfig {
  const value = parse(text)
  if (!value || typeof value !== 'object') badArgs('Board YAML must be a mapping')
  for (const key of ['id', 'name', 'slug', 'owner', 'created_by', 'created_at', 'updated_at']) if (typeof value[key] !== 'string' || !value[key]) badArgs(`Invalid board ${key}`)
  if (!/^brd_[0-9a-f]{6}$/.test(value.id)) badArgs('Invalid board id')
  if (!['private', 'workspace'].includes(value.visibility)) badArgs('Invalid board visibility')
  if (!Array.isArray(value.participants) || value.participants.some((id: unknown) => typeof id !== 'string')) badArgs('Invalid board participants')
  for (const key of ['stalled_after_minutes', 'long_running_after_minutes']) if (!Number.isInteger(value[key]) || value[key] <= 0) badArgs(`Invalid board ${key}`)
  if (value.description !== undefined && typeof value.description !== 'string') badArgs('Invalid board description')
  if (!Array.isArray(value.columns) || !value.columns.length) badArgs('Board must have columns')
  const ids = new Set<string>()
  for (const column of value.columns) {
    if (!column || typeof column.id !== 'string' || !column.id || typeof column.name !== 'string' || !column.name || !Number.isFinite(column.order) || ids.has(column.id)) badArgs('Invalid board column')
    if (column.wip_limit !== undefined && (!Number.isInteger(column.wip_limit) || column.wip_limit <= 0)) badArgs('Invalid column WIP limit')
    if (column.terminal !== undefined && typeof column.terminal !== 'boolean') badArgs('Invalid terminal column')
    ids.add(column.id)
  }
  return { ...value, archived_at: value.archived_at ?? null }
}
export function slugify(text: string): string { return text.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'untitled' }
export function cardFilename(card: Pick<CardRecord, 'order' | 'title' | 'archived_at'>): string {
  return `${card.archived_at ? 'archived/' : ''}${card.order}-${slugify(card.title)}.card.md`
}
export async function openBoard(folder: string, { clock = Date.now, logger = console, filenameFor = cardFilename }: { clock?: () => number; logger?: BoardLogger; filenameFor?: (card: CardRecord) => string } = {}) {
  const boardFile = path.join(folder, 'board.yaml')
  let boardText: string
  let board: BoardConfig
  try { await requireBoardPath(folder, boardFile); boardText = await fs.readFile(boardFile, 'utf8'); board = parseBoard(boardText) } catch (error) { throw new BoardError('bad-args', { key: 'boards:errors.board.cannotOpen', params: { file: boardFile, detail: (error as Error).message } }) }
  const contents = new Map<string, string>(); const cards = new Map<string, CardSummary>()
  // Reload replaces the entire snapshot; it must share the mutation lock.
  const mutex = new KeyedLock()
  const lifecycle = createStoreLifecycle('board', logger)
  const { managed, emit } = lifecycle
  async function filenames(): Promise<string[]> {
    const top = (await fs.readdir(folder)).filter((name) => name.endsWith('.card.md'))
    try { await requireBoardPath(folder, path.join(folder, 'archived')); top.push(...(await fs.readdir(path.join(folder, 'archived'))).filter((name) => name.endsWith('.card.md')).map((name) => `archived/${name}`)) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    return top
  }
  async function loadCards(): Promise<boolean> {
    const next = new Map<string, CardSummary>(); const nextContents = new Map<string, string>()
    for (const filename of await filenames()) {
      const file = path.join(folder, filename)
      let text: string
      try { await requireBoardPath(folder, file); text = await fs.readFile(file, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
      try {
        const card = readCardFrontmatter(text, filename)
        if (next.has(card.id)) badArgs(`Duplicate card id ${card.id}`)
        next.set(card.id, card); nextContents.set(filename, text)
      } catch (error) {
        const backup = quarantineCorruptFile(file)
        if (backup) await fs.unlink(file)
        logger.error(`Corrupt card ${file}; quarantined as ${backup}`, error)
      }
    }
    const changed = contents.size !== nextContents.size || [...nextContents].some(([name, text]) => contents.get(name) !== text)
    cards.clear(); contents.clear()
    for (const [id, card] of next) cards.set(id, card)
    for (const [name, text] of nextContents) contents.set(name, text)
    return changed
  }
  await loadCards()
  for (const card of cards.values()) {
    for (const other of card.blocks) if (!cards.get(other)?.waits_for.includes(card.id)) logger.warn(`One-sided edge ${card.id} blocks ${other}`)
    for (const other of card.waits_for) if (!cards.get(other)?.blocks.includes(card.id)) logger.warn(`One-sided edge ${card.id} waits_for ${other}`)
  }
  async function reload() {
    return mutex.run('state', async () => {
      if (lifecycle.isClosed()) return
      let changed = false
      try {
        await requireBoardPath(folder, boardFile)
        const text = await fs.readFile(boardFile, 'utf8')
        if (text !== boardText) { board = parseBoard(text); boardText = text; changed = true }
      } catch (error) { logger.error(`Cannot reload ${boardFile}`, error) }
      changed = await loadCards() || changed
      if (changed) emit()
    })
  }
  const trackedReload = managed(reload)
  await lifecycle.startWatcher(folder, 1, file => file.endsWith('.card.md') || file === boardFile, trackedReload)
  function read() { return { board: structuredClone(board), cards: [...cards.values()].map((card) => structuredClone(card)) } }
  async function readCard(id: string): Promise<CardRecord> {
    const card = cards.get(id)
    if (!card) throw new BoardError('no-such-card', { key: 'boards:errors.notFound.card' })
    await requireBoardPath(folder, path.join(folder, card.filename))
    return parseCard(await fs.readFile(path.join(folder, card.filename), 'utf8'), card.filename)
  }
  function availableFilename(card: CardRecord): string {
    const filename = filenameFor(card)
    return [...cards.values()].some((other) => other.id !== card.id && other.filename === filename) ? filename.replace('.card.md', `-${card.id}.card.md`) : filename
  }
  async function events(input: BoardEventInput | BoardEventInput[]) {
    for (const event of Array.isArray(input) ? input : [input]) {
      await appendHistory(folder, event, clock)
      if (event.action === 'comment-removed' && typeof event.card === 'string' && typeof event.index === 'number') await shiftReadMarksAfterRemoval(folder, event.card, event.index)
    }
  }
  async function write(id: string, mutate: (current: CardRecord) => CardRecord, event: BoardEventInput | ((card: CardRecord) => BoardEventInput | BoardEventInput[])): Promise<CardRecord> {
    return mutex.run('state', async () => {
      let current = await readCard(id)
      // Check again immediately before applying the patch; appenders always receive fresh comments.
      const latest = await readCard(id)
      if (latest.updated_at !== current.updated_at || serializeCard(latest) !== serializeCard(current)) current = latest
      const next = mutate(current); next.updated_at = new Date(clock()).toISOString()
      const filename = availableFilename(next); const text = serializeCard(next)
      await requireBoardPath(folder, path.join(folder, filename))
      await writeTextAtomic(path.join(folder, filename), text)
      if (filename !== current.filename) { await fs.unlink(path.join(folder, current.filename)); contents.delete(current.filename) }
      next.filename = filename; contents.set(filename, text); cards.set(id, readCardFrontmatter(text, filename))
      await events(typeof event === 'function' ? event(next) : event)
      emit(); return structuredClone(next)
    })
  }
  /** Stage a whole card group and its history under the same state lock. */
  async function writeMany(ids: string[], mutate: (current: CardRecord[], config: BoardConfig, siblings: CardSummary[]) => Promise<{ cards: CardRecord[]; events: BoardEventInput[] }>): Promise<CardRecord[]> {
    return mutex.run('state', async () => {
      // Refresh the full ordering snapshot while reload and local writers are excluded.
      await requireBoardPath(folder, boardFile)
      boardText = await fs.readFile(boardFile, 'utf8'); board = parseBoard(boardText)
      await loadCards()
      const current = await Promise.all(ids.map(readCard))
      const staged = await mutate(current, structuredClone(board), read().cards)
      if (staged.cards.length !== ids.length || staged.cards.some((card, index) => card.id !== ids[index])) badArgs('Batch card identity cannot change')
      const changes = new Map<string, string | null>()
      const filenamesUsed = new Set([...cards.values()].filter(card => !ids.includes(card.id)).map(card => card.filename))
      const at = clock()
      for (const card of staged.cards) {
        card.updated_at = new Date(at).toISOString()
        let filename = filenameFor(card)
        if (filenamesUsed.has(filename)) filename = filename.replace('.card.md', `-${card.id}.card.md`)
        if (filenamesUsed.has(filename)) badArgs('Batch card filename collision')
        filenamesUsed.add(filename); card.filename = filename
        const text = serializeCard(card); parseCard(text, filename)
        changes.set(filename, text)
      }
      for (const card of current) if (!filenamesUsed.has(card.filename)) changes.set(card.filename, null)
      const historyFile = staged.events.length ? await historyAppendPath(folder, new Date(at).toISOString()) : undefined
      await commitFiles(folder, changes, async () => { for (const event of staged.events) await appendHistory(folder, event, () => at) }, historyFile)
      for (const card of current) contents.delete(card.filename)
      for (const card of staged.cards) { const text = changes.get(card.filename)! as string; contents.set(card.filename, text); cards.set(card.id, readCardFrontmatter(text, card.filename)) }
      emit(); return structuredClone(staged.cards)
    })
  }
  async function add(card: CardRecord, event: BoardEventInput): Promise<CardRecord> {
    return mutex.run('state', async () => {
      if (cards.has(card.id)) badArgs(`Card ${card.id} already exists`)
      const filename = availableFilename(card); const text = serializeCard(card)
      if ([...cards.values()].some((candidate) => candidate.filename === filename)) badArgs(`Card file ${filename} already exists`)
      await requireBoardPath(folder, path.join(folder, filename))
      await writeTextAtomic(path.join(folder, filename), text)
      card.filename = filename; contents.set(filename, text); cards.set(card.id, readCardFrontmatter(text, filename))
      await events(event); emit(); return structuredClone(card)
    })
  }
  async function writeBoard(mutate: (current: BoardConfig) => BoardConfig, event: BoardEventInput | BoardEventInput[] | null): Promise<BoardConfig> {
    return mutex.run('state', async () => {
      await requireBoardPath(folder, boardFile)
      const current = parseBoard(await fs.readFile(boardFile, 'utf8'))
      const next = mutate(current); next.updated_at = new Date(clock()).toISOString()
      const text = stringify(next, { lineWidth: 0 }); parseBoard(text)
      await writeTextAtomic(boardFile, text); board = next; boardText = text
      if (event) await events(event)
      emit(); return structuredClone(next)
    })
  }
  async function deleteCard(id: string, event: BoardEventInput) {
    return mutex.run('state', async () => {
      const card = await readCard(id)
      await fs.unlink(path.join(folder, card.filename)); contents.delete(card.filename); cards.delete(id)
      await events(event); emit()
    })
  }
  // A card read waits for any write in flight: a move renames the card's file, and a read
  // that started from the old name would find it gone.
  const readCurrentCard = (id: string) => mutex.run('state', () => readCard(id))
  return { folder, read, readCard: managed(readCurrentCard), write: managed(write), writeMany: managed(writeMany), add: managed(add), writeBoard: managed(writeBoard), deleteCard: managed(deleteCard), appendEvent: managed(events), reload: trackedReload,
    subscribe: lifecycle.subscribe,
    close: lifecycle.close,
  }
}
export type BoardStore = Awaited<ReturnType<typeof openBoard>>
