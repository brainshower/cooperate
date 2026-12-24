import { englishT } from '../../shared/i18n'
// =============================================================================
// Upgrading items to the installed data format, and putting a pre-upgrade copy
// back (REQ-034, REQ-035, REQ-046). All-or-nothing per item (INV-06): the new
// format is written to a folder beside the item and swapped in only when it is
// complete; a failure leaves every file as it was and is recorded on the
// registry entry, so the item stays read-only across restarts.
// =============================================================================

import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import { ITEM_ID_PATTERN, UPGRADE_STEP_TIMEOUT_MS, type By, type ItemFile, type UpgradeFailure } from '../../shared/extensionData'
import { addBackup, backupsDir, listBackups } from './backups'
import { byFor } from './changeDelivery'
import { bodyRefusal, checkFieldValue, heldValue } from './fieldChecks'
import { appendHistory, HISTORY_DIR } from './history'
import { ITEM_FILE, README_FILE, itemReadme, parseItemFile, serializeItemFile, workFolderName, type ItemStore, type LoadedItem, type SetAside } from './itemStore'
import { FILES_DIR, RECORDS_DIR, kindOfRecordId, newRecordId, readRecords, recordFilesDir, recordPath, serializeRecord, type StoredRecord } from './records'
import { runUpgradeStep, type UpgradeItem } from './upgrade'
import { refuse, type DataCaller } from './types'

const UPGRADE_BY: By = { kind: 'cate', reason: 'upgrade' }
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

interface UpgradedRecord { record: StoredRecord; filesFrom: string | null; files: string[] }
interface UpgradedItem { name: string; description: string; settings: Record<string, unknown>; records: UpgradedRecord[] }

/** The upgrade's result against the new declaration; throws with what is wrong. */
export function checkUpgradedItem(declaration: ExtensionDeclaration, itemKind: string, before: Map<string, { record: StoredRecord; files: string[] }>, result: unknown, at: string): UpgradedItem {
  const fail = (message: string): never => { throw new Error(message) }
  if (!isObject(result)) return fail(englishT('extensions:dataUpgrade.resultShape'))
  const name = typeof result.name === 'string' && result.name.trim() !== '' ? result.name : fail(englishT('extensions:dataUpgrade.itemName'))
  const description = typeof result.description === 'string' ? result.description : fail(englishT('extensions:dataUpgrade.descriptionText'))
  const settings: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(isObject(result.settings) ? result.settings : fail(englishT('extensions:dataUpgrade.settingsObject')))) {
    const field = declaration.data.settings[key]
    if (!field) fail(englishT('extensions:dataUpgrade.settingUnknown', { setting: String(key) }))
    const checked = checkFieldValue(key, field!, value)
    if (!checked.ok) fail(englishT('extensions:dataUpgrade.settingLabel', { setting: String(checked.refusal.message) }))
    settings[key] = heldValue(field, value)
  }
  for (const [key, field] of Object.entries(declaration.data.settings)) if (field.required && settings[key] === undefined) fail(englishT('extensions:dataUpgrade.requiredSetting', { setting: String(key) }))
  if (!Array.isArray(result.records)) return fail(englishT('extensions:dataUpgrade.recordsArray'))
  const holds = declaration.data.itemKinds[itemKind]?.records ?? []
  const taken = new Set(before.keys())
  const renamed = new Map<string, string>()
  const seen = new Set<string>()
  const drafts: Array<{ given: string; id: string; kind: string; fields: Record<string, unknown>; body: string; attachments: string[] | null }> = []
  for (const raw of result.records as unknown[]) {
    if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.kind !== 'string') return fail(englishT('extensions:dataUpgrade.recordIdAndKind'))
    if (seen.has(raw.id)) fail(englishT('extensions:dataUpgrade.duplicateRecord', { record: String(raw.id) }))
    seen.add(raw.id)
    if (!declaration.data.recordKinds[raw.kind] || !holds.includes(raw.kind)) fail(englishT('extensions:dataUpgrade.unknownRecordKind', { record: String(raw.id), itemKind: String(itemKind), recordKind: String(raw.kind) }))
    // Only CoOperate makes ids: a record that wasn't there, or changed kind, gets a new one.
    let id = raw.id
    if (!before.has(id) || kindOfRecordId(id) !== raw.kind) {
      id = newRecordId(raw.kind, candidate => taken.has(candidate))
      taken.add(id)
      renamed.set(raw.id, id)
    }
    if (raw.attachments !== undefined && (!Array.isArray(raw.attachments) || raw.attachments.some(entry => typeof entry !== 'string'))) fail(englishT('extensions:dataUpgrade.attachmentList', { record: String(raw.id) }))
    drafts.push({ given: raw.id, id, kind: raw.kind, fields: isObject(raw.fields) ? { ...raw.fields } : {}, body: typeof raw.body === 'string' ? raw.body : raw.body === undefined || raw.body === null ? '' : fail(englishT('extensions:dataUpgrade.bodyText', { record: String(raw.id) })),
      attachments: Array.isArray(raw.attachments) ? raw.attachments as string[] : null })
  }
  const kindOf = new Map(drafts.map(draft => [draft.id, draft.kind]))
  const records = drafts.map((draft): UpgradedRecord => {
    const declared = declaration.data.recordKinds[draft.kind]!
    const old = before.get(draft.given)
    const files = old?.files ?? []
    const kept = draft.attachments ?? files
    for (const file of kept) if (!files.includes(file)) fail(englishT('extensions:dataUpgrade.addAttachment', { record: String(draft.given), attachment: String(file) }))
    const fields: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(draft.fields)) {
      if (value === null || value === undefined) continue
      const field = declared.fields[key]
      if (!field) fail(englishT('extensions:dataUpgrade.fieldUnknown', { record: String(draft.given), kind: String(draft.kind), field: String(key) }))
      const checked = checkFieldValue(key, field!, value)
      if (!checked.ok) fail(englishT('extensions:dataUpgrade.recordProblem', { record: String(draft.given), detail: String(checked.refusal.message) }))
      let stored = heldValue(field, value)
      if (field!.type === 'link' && field!.to?.scope === 'same-item') {
        stored = renamed.get(value as string) ?? value
        if (kindOf.get(stored as string) !== field!.to.kind) fail(englishT('extensions:dataUpgrade.sameItemLink', { record: String(draft.given), field: String(key), kind: String(field!.to.kind) }))
      } else if (field!.type === 'link') {
        const [itemId, recordId] = (value as string).split('/')
        if (!ITEM_ID_PATTERN.test(itemId ?? '') || !recordId) fail(englishT('extensions:dataUpgrade.crossItemLink', { record: String(draft.given), field: String(key) }))
      } else if (field!.type === 'file' && !kept.includes(value as string)) fail(englishT('extensions:dataUpgrade.unattachedFile', { record: String(draft.given), field: String(key) }))
      fields[key] = stored
    }
    for (const [key, field] of Object.entries(declared.fields)) if (field.required && fields[key] === undefined) fail(englishT('extensions:dataUpgrade.requiredField', { record: String(draft.given), field: String(key) }))
    const refused = bodyRefusal(declared, draft.body)
    if (refused) fail(englishT('extensions:dataUpgrade.recordProblem', { record: String(draft.given), detail: String(refused.message) }))
    const unchanged = old && old.record.id === draft.id && old.record.kind === draft.kind && same(old.record.fields, fields) && old.record.body === draft.body
    return {
      record: { id: draft.id, kind: draft.kind, fields, body: draft.body, created: old?.record.created || at,
        updated: unchanged ? old.record.updated : at, updatedBy: unchanged ? old.record.updatedBy : UPGRADE_BY },
      filesFrom: old ? old.record.id : null, files: kept,
    }
  })
  return { name, description, settings, records }
}

export type UpgradeOutcome = 'upgraded' | 'failed' | 'not-needed'

/** How many upgrades run their extension's code at once; each is a worker thread. */
const UPGRADES_AT_ONCE = 4

export class ItemUpgrades {
  private running = 0
  private readonly waiting: Array<() => void> = []

  constructor(private readonly store: ItemStore) {}

  private async turn<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= UPGRADES_AT_ONCE) await new Promise<void>(resolve => this.waiting.push(resolve))
    this.running += 1
    try { return await work() } finally {
      this.running -= 1
      this.waiting.shift()?.()
    }
  }

  private needsUpgrade(item: LoadedItem): boolean {
    return !!item.known && item.known.installed && item.file.formatVersion < item.known.declaration.data.formatVersion
  }

  /** Upgrade one item if the installed format is newer. A failed one is retried only when asked,
   *  or when the extension has been replaced since (REQ-035.4, .6). */
  upgradeItem(itemId: string, retryFailed: boolean, replaced = false): Promise<UpgradeOutcome> {
    const run = this.store.lock(itemId, () => this.upgradeLocked(itemId, retryFailed, replaced))
    const settled = run.then(() => undefined, () => undefined)
    this.store.upgrading.set(itemId, settled)
    void settled.then(() => { if (this.store.upgrading.get(itemId) === settled) this.store.upgrading.delete(itemId) })
    return run
  }

  /** Every item (of one extension, or of all) that needs it. With an extension named, that
   *  extension was just replaced: an item of it that needs no upgrade is still announced as
   *  changed, because what it is under the new version may differ (an item saved by a newer
   *  version stops being read-only once the installed format reaches its own; REQ-018.8, .9). */
  async upgradeAll(extensionId: string | undefined, retryFailed: boolean): Promise<void> {
    const ids = this.store.registry.all().filter(([, entry]) => !entry.missing && (extensionId === undefined || entry.extension === extensionId)).map(([id]) => id)
    await Promise.all(ids.map(id => this.upgradeItem(id, retryFailed, extensionId !== undefined).catch(error => { this.store.logger.error(`[extension data] upgrading ${id} failed unexpectedly`, error) })))
  }

  /** The work, for a caller that holds the item's lock. */
  async upgradeLocked(itemId: string, retryFailed: boolean, replaced = false): Promise<UpgradeOutcome> {
    const { store } = this
    let item = await store.tryItem(itemId, false)
    if (!item || !item.known) return 'not-needed'
    if (!this.needsUpgrade(item)) {
      // An upgrade that failed earlier is no longer wanted (the extension was replaced with one at the
      // item's own format): the item is as it should be, so it stops being read-only (REQ-035.4, .6).
      const cleared = !!item.entry.upgradeFailed && item.known.installed
      if (cleared) {
        store.registry.update(itemId, { upgradeFailed: undefined })
        await store.saveRegistry()
      }
      if (cleared || replaced) store.itemEvents.emit({ itemId, kind: 'changed' })
      return 'not-needed'
    }
    const known = item.known
    const failed = item.entry.upgradeFailed
    if (failed && !retryFailed && failed.version === known.version) return 'failed'
    const from = item.file.formatVersion
    const to = known.declaration.data.formatVersion
    const at = store.stamp()
    try {
      // The folder is about to be built anew: what an unfinished change set aside is settled first,
      // so a record that was never removed is upgraded with the rest.
      const aside = await store.recoverStagingLocked(itemId)
      await store.hooks.settle?.(itemId)
      item = await store.item(itemId, false)
      const source = await known.readUpgradeSource()
      if (!source) throw new Error(englishT('extensions:dataUpgrade.moduleMissing'))
      const { fs } = store
      const attachedIn = async (dir: string): Promise<string[]> => (await fs.list(dir)).filter(entry => !entry.isDirectory && !entry.isSymlink).map(entry => entry.name)
      const found: Array<{ record: StoredRecord; files: string[] }> = []
      /** Where each record's attached files are: the item's folder, and for what is set aside, there too. */
      const heldIn = new Map<string, string[]>()
      for (const record of await readRecords(fs, item.folder)) {
        if (record.malformed) throw new Error(englishT('extensions:dataUpgrade.recordUnreadable', { record: String(record.id) }))
        const held = recordFilesDir(fs, item.folder, record.id)
        found.push({ record, files: await attachedIn(held) })
        heldIn.set(record.id, [held])
      }
      // A record that still could not be put back was never removed (no log line says so; INV-02): it
      // is one of the item's records, in the old format. It is read from where it was set aside and
      // goes through the upgrade with the rest (REQ-034.4), by the rules it is put back by: a record
      // that is in the item now stays, and an attached file is added where none has its name.
      for (const { folder, records } of aside) {
        const staged = await readRecords(fs, folder)
        for (const id of records) {
          let entry = found.find(candidate => candidate.record.id === id)
          const record = staged.find(candidate => candidate.id === id)
          if (!entry && record) {
            if (record.malformed) throw new Error(englishT('extensions:dataUpgrade.unfinishedRecordUnreadable', { record: String(id) }))
            entry = { record, files: [] }
            found.push(entry)
            heldIn.set(id, [])
          }
          if (!entry) continue
          const held = recordFilesDir(fs, folder, id)
          for (const name of await attachedIn(held)) if (!entry.files.includes(name)) entry.files.push(name)
          heldIn.get(id)!.push(held)
        }
      }
      // In creation order, as the records of an item are always read.
      found.sort((a, b) => (a.record.created < b.record.created ? -1 : a.record.created > b.record.created ? 1 : a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0))
      const before = new Map(found.map(entry => [entry.record.id, entry]))
      let current: unknown = {
        settings: item.file.settings, name: item.file.name, description: item.file.description,
        records: [...before.values()].map(({ record, files }) => ({ id: record.id, kind: record.kind, fields: record.fields, body: record.body, attachments: files })),
      } satisfies UpgradeItem
      for (let version = from; version < to; version += 1) {
        const input = current as UpgradeItem
        const step = await this.turn(() => runUpgradeStep(source, version, input, store.options.upgradeStepTimeoutMs ?? UPGRADE_STEP_TIMEOUT_MS))
        if (!step.ok) throw new Error(to - from > 1 ? englishT('extensions:dataUpgrade.failedFormat', { oldVersion: String(version), newVersion: String(version + 1), detail: String(step.error) }) : step.error)
        current = step.item
      }
      const upgraded = checkUpgradedItem(known.declaration, item.file.kind, before, current, at)
      await this.swapIn(item, { ...item.file, name: upgraded.name, description: upgraded.description, settings: upgraded.settings, formatVersion: to }, upgraded.records, new Set(before.keys()), from, at, aside, heldIn)
      const taken = aside.flatMap(({ records }) => records)
      if (taken.length > 0) store.logger.warn(`[extension data] a change to ${itemId} never finished; ${taken.join(', ')} could not be put back and ${taken.length === 1 ? 'was' : 'were'} taken into the update from where ${taken.length === 1 ? 'it was' : 'they were'} set aside`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const failure: UpgradeFailure = { version: known.version, fromFormat: from, toFormat: to, error: message, at, noticeShownAt: failed && failed.version === known.version ? failed.noticeShownAt : null }
      store.registry.update(itemId, { upgradeFailed: failure })
      await store.saveRegistry()
      store.logger.warn(`[extension data] could not update ${item.file.name} (${itemId}) to format ${to} of ${known.id}: ${message}`)
      store.itemEvents.emit({ itemId, kind: 'upgrade-failed' })
      return 'failed'
    }
    store.registry.update(itemId, { upgradeFailed: undefined, updatedAt: at })
    await store.saveRegistry()
    store.changes.emit({ item: itemId, changes: [{ action: 'upgrade' }], by: UPGRADE_BY })
    store.itemEvents.emit({ itemId, kind: 'changed' })
    return 'upgraded'
  }

  /** A file is copied by its bytes; a folder, or a link (kept as the link it is), whole. */
  private async carry(from: string, to: string, entry: { isDirectory: boolean; isSymlink?: boolean }): Promise<void> {
    const { fs } = this.store
    if (entry.isDirectory || entry.isSymlink) { await fs.copyDir(from, to); return }
    const data = await fs.readBinary(from)
    if (data) await fs.writeBinary(to, data)
  }

  /** Everything in the item's folder that the upgrade never saw goes into the new folder as it is (INV-05):
   *  files and folders someone added beside the item's own, record files named by hand, and anything
   *  under `files/` that isn't a record's. What the upgrade was given (`seen`: the records and their
   *  attached files) is written from its result instead, so what it removed is removed. */
  private async carryOver(item: LoadedItem, next: string, seen: ReadonlySet<string>, aside: readonly SetAside[]): Promise<void> {
    const { fs } = this.store
    const taken = new Set(aside.map(({ folder }) => fs.basename(folder)))
    for (const entry of await fs.list(item.folder)) {
      // What was set aside and never logged went into the upgrade (`taken`); it is not also kept as it was.
      // (Any other staging folder still here goes along as it is: the next open settles it.)
      if (entry.name === ITEM_FILE || entry.name === README_FILE || entry.name === HISTORY_DIR || taken.has(entry.name)) continue
      const from = fs.join(item.folder, entry.name)
      const to = fs.join(next, entry.name)
      if (!entry.isDirectory || entry.isSymlink || (entry.name !== RECORDS_DIR && entry.name !== FILES_DIR)) { await this.carry(from, to, entry); continue }
      for (const child of await fs.list(from)) {
        const owned = entry.name === RECORDS_DIR
          ? !child.isDirectory && child.name.endsWith('.md') && seen.has(child.name.slice(0, -3))
          : child.isDirectory && !child.isSymlink && seen.has(child.name)
        if (!owned) await this.carry(fs.join(from, child.name), fs.join(to, child.name), child)
      }
    }
    // Set aside with no record the upgrade was given (a file named by hand, attachments of no record):
    // put where it would have been put back, as it is.
    for (const { folder, records } of aside) {
      for (const id of records) {
        if (seen.has(id)) continue
        for (const [dir, name] of [[RECORDS_DIR, `${id}.md`], [FILES_DIR, id]] as const) {
          const child = (await fs.list(fs.join(folder, dir))).find(candidate => candidate.name === name)
          if (child && (await fs.kind(fs.join(next, dir, name))) === null) await this.carry(fs.join(folder, dir, name), fs.join(next, dir, name), child)
        }
      }
    }
  }

  /** Write the new format beside the item, keep a copy of the old one, and swap. `heldIn` names the
   *  folders each record's attached files are in: the item's, and for a record still set aside, that folder's. */
  private async swapIn(item: LoadedItem, file: ItemFile, records: UpgradedRecord[], seen: ReadonlySet<string>, fromFormat: number, at: string,
    aside: readonly SetAside[], heldIn: ReadonlyMap<string, readonly string[]>): Promise<void> {
    const { store } = this
    const { fs } = store
    const parent = fs.dirname(item.folder)
    const next = fs.join(parent, workFolderName(item.id, 'new'))
    try {
      await fs.mkdir(fs.join(next, RECORDS_DIR))
      await this.carryOver(item, next, seen, aside)
      await fs.writeText(fs.join(next, ITEM_FILE), serializeItemFile(file))
      await fs.writeText(fs.join(next, README_FILE), itemReadme(file, item.known))
      for (const { record, filesFrom, files } of records) {
        const order = Object.keys(item.known?.declaration.data.recordKinds[record.kind]?.fields ?? {})
        await fs.writeText(recordPath(fs, next, record.id), serializeRecord(record, order))
        if (!filesFrom) continue
        const kept = fs.join(next, FILES_DIR, record.id)
        // The item's own folder comes first: what is there now is what counts.
        for (const [index, held] of (heldIn.get(filesFrom) ?? [recordFilesDir(fs, item.folder, filesFrom)]).entries()) {
          for (const child of await fs.list(held)) {
            if (index > 0 && (await fs.kind(fs.join(kept, child.name))) !== null) continue
            // Folders (and links) among a record's files aren't attachments the upgrade was given: they stay with the record.
            if (child.isDirectory || child.isSymlink) { await this.carry(fs.join(held, child.name), fs.join(kept, child.name), child); continue }
            if (!files.includes(child.name)) continue
            const data = await fs.readBinary(fs.join(held, child.name))
            if (data) await fs.writeBinary(fs.join(kept, child.name), data)
          }
        }
      }
      if ((await fs.kind(fs.join(item.folder, HISTORY_DIR))) === 'dir') await fs.copyDir(fs.join(item.folder, HISTORY_DIR), fs.join(next, HISTORY_DIR))
      await appendHistory(fs, next, { at, by: UPGRADE_BY, changes: [{ action: 'upgrade' }] })
      await addBackup(fs, backupsDir(fs, store.workspacePath, item.entry.extension, item.id), item.folder, fromFormat, at)
      await this.replaceFolder(item, next)
    } catch (error) {
      await fs.remove(next).catch(() => undefined)
      throw error
    }
  }

  /** Put `next` where the item's folder is; the old folder goes only once the new one is in place. */
  private async replaceFolder(item: LoadedItem, next: string): Promise<void> {
    const { fs } = this.store
    const old = fs.join(fs.dirname(item.folder), workFolderName(item.id, 'old'))
    await this.store.movingFolder(item.id, async () => {
      await fs.rename(item.folder, old)
      try { await fs.rename(next, item.folder) } catch (error) {
        await fs.rename(old, item.folder)
        throw error
      }
      await fs.remove(old).catch(error => { this.store.logger.warn(`[extension data] could not clear ${old}`, error) })
      await this.store.trackFolder(item.folder)
    })
    this.store.hooks.moved?.(item.id)
  }

  /** `data revert`: the item's records, settings and attachments from a backup, the log kept, then upgraded again (REQ-046.3). */
  async revert(caller: DataCaller, item: LoadedItem, backupId: unknown): Promise<{ result: { item: { id: string; name: string; formatVersion: number }; revertedTo: string; upgraded: boolean }; backupAt: string }> {
    const { store } = this
    const { fs } = store
    if (typeof backupId !== 'string' || backupId.trim() === '') refuse('bad-args', englishT('extensions:dataUpgrade.backupId'))
    const dir = backupsDir(fs, store.workspacePath, item.entry.extension, item.id)
    const backup = (await listBackups(fs, dir)).find(candidate => candidate.id === backupId.trim())
    if (!backup) refuse('no-such-backup', englishT('extensions:dataUpgrade.backupMissing', { item: String(item.file.name), itemId: String(item.id), backup: String(backupId), command: String(item.id) }))
    const source = fs.join(dir, backup.folder)
    const kept = parseItemFile((await fs.readText(fs.join(source, ITEM_FILE))) ?? '')
    if (!kept) refuse('no-such-backup', englishT('extensions:dataUpgrade.backupUnreadable', { backup: String(backup.id), item: String(item.file.name) }))
    const by = byFor(caller, item.entry.extension)
    const at = store.stamp()
    const file: ItemFile = { ...item.file, name: kept.name, description: kept.description, settings: kept.settings, formatVersion: kept.formatVersion }
    const next = fs.join(fs.dirname(item.folder), workFolderName(item.id, 'new'))
    try {
      // What an unfinished change set aside is settled while the folder it belongs to is still there.
      await store.recoverStagingLocked(item.id)
      await store.hooks.settle?.(item.id)
      file.interruptedChanges = (await store.item(item.id, false)).file.interruptedChanges
      await fs.copyDir(source, next)
      await fs.remove(fs.join(next, HISTORY_DIR))
      if ((await fs.kind(fs.join(item.folder, HISTORY_DIR))) === 'dir') await fs.copyDir(fs.join(item.folder, HISTORY_DIR), fs.join(next, HISTORY_DIR))
      await fs.writeText(fs.join(next, ITEM_FILE), serializeItemFile(file))
      await appendHistory(fs, next, { at, by, changes: [{ action: 'revert' }] })
      await this.replaceFolder(item, next)
    } catch (error) {
      await fs.remove(next).catch(() => undefined)
      refuse('write-failed', englishT('extensions:dataUpgrade.restoreFailed', { item: String(item.file.name), itemId: String(item.id), detail: String(error instanceof Error ? error.message : String(error)) }))
    }
    store.rememberName(item.id, file.name)
    store.registry.update(item.id, { updatedAt: at, upgradeFailed: undefined })
    await store.saveRegistry()
    store.changes.emit({ item: item.id, changes: [{ action: 'revert' }], by })
    store.itemEvents.emit({ itemId: item.id, kind: 'changed' })
    const outcome = await this.upgradeLocked(item.id, true)
    const after = await store.item(item.id, false)
    await store.writeReadme(after)
    return { result: { item: { id: item.id, name: after.file.name, formatVersion: after.file.formatVersion }, revertedTo: backup.id, upgraded: outcome === 'upgraded' }, backupAt: backup.at }
  }
}
