import { sourceFileExtensions } from '../../shared/sourceFileExtensions'
import { attachmentStandIn } from './attachmentStandIn'
import { proveConnector } from '../sources/customProof'
import { customConnector } from '../sources/engines/customConnector'
import { bindMcpSource } from '../externalTools/mcpSource'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { InterruptedChangeNotice, ItemSourceRow, ItemSourceBinding } from '../../shared/extensionData'
import { englishT, t } from '../../shared/i18n'
import { interruptedChangeText } from '../../shared/interruptedChangeText'
import { observeShownSource } from '../sources/folderObservation'
import { SourceError, sourceText, type SourceMessage } from '../sources/fileSafety'
import { sourceIssue } from '../sources/sourceHealth'
import { findSource } from '../sources/findSource'
import { forDisplay } from '../sources/parsedSources'
import { warmParsedSources } from '../sources/parseWorker'
import { withSourceHolds } from '../sources/hold'
import { isDataless } from '../sources/datalessFile'
import { placeholderEvents, waitForDownload } from '../sources/cloudPlaceholder'
import { createSourceFile, checkSourceFile, openFileSource } from '../sources/formats'
import { announceSourceWrite, watchSources } from '../sources/watchSources'
import { SourceRegistry } from '../sources/registry'
import { RECORDS_DIR } from './records'
import { removeLeftoverCopies } from '../sources/safeWrite'
import { hasKeptChange, interruptedSourceChanges, recoverInterruptedChange } from '../sources/snapshots'
import { initializeSideFile } from '../sources/sideFiles'
import { checkItemExamples } from '../actions/itemExamples'
import { contractOnSheet, lookAlikeOffer, lookedAtSheets, sheetInUse } from '../sources/lookAlikeSheets'
import { lookAlikeGroups } from '../sources/engines/spreadsheet/lookAlike'
import { sourceDiscovery, workbookSheets } from '../sources/workbookSheets'
import type { ItemStore } from './itemStore'
import type { KnownExtension, WorkspaceItems, WorkspaceItemsOptions } from './types'

type SourceMethods = 'reportMcpStatus' | 'mcpChoices' | 'connectMcpSource' | 'sourceRows' | 'sourceContext' | 'observeSourceWrite' | 'connectSource' | 'testSources' | 'disconnectSource'
  | 'clearSourceNotice' | 'offerLookAlikeSheets' | 'switchToLookAlikeSheet' | 'keepSheet' | 'sourceSheets' | 'fileSheets'
export function workspaceSources(store: ItemStore, options: WorkspaceItemsOptions): Pick<WorkspaceItems, SourceMethods> & { noticeOwnEdit(itemId: string): void; recoverInterruptedWrites(): Promise<void>; settleOwnRecords(itemId: string): Promise<void>; settleKept(itemId: string): Promise<void>; dismissInterruptedChanges(itemId: string): Promise<void>; startWatch(): Promise<void>; closeWatch(): Promise<void>; reconcileSources(extensionId?: string, itemId?: string): Promise<void>; forgetItem(itemId: string): void } {
  const registry = new SourceRegistry(options.workspacePath)
  function approvedServer(file: import('../../shared/extensionData').ItemFile, id: string) {
    const recorded = file.mcpSources?.[id], grant = options.mcpGrants?.get(file.extension, file.id, id)
    return grant && recorded && grant.serverId === recorded.serverId && grant.dataset === recorded.dataset
      && grant.access === recorded.access && grant.dataName === recorded.dataName ? grant : undefined
  }
  const grants = async () => new Set(await options.approvedSourcePaths?.() ?? [])
  const changed = (itemId: string) => store.itemEvents.emit({ itemId, kind: 'changed' })
  const serverProblems = new Map<string, Map<string, { message: string; signIn?: boolean; reselect?: boolean }>>()
  const notices = new Map<string, Set<string>>()
  const watches = options.local === false ? undefined : watchSources(registry, (entry, origin) => {
    for (const owner of entry.owners) {
      if (origin === 'status') { changed(owner.itemId); continue }
      const pending = notices.get(owner.itemId) ?? new Set<string>()
      if (origin === 'outside' && options.isOpen?.(owner.itemId)) pending.add(owner.sourceId)
      else pending.delete(owner.sourceId)
      if (pending.size) notices.set(owner.itemId, pending)
      else notices.delete(owner.itemId)
      if (origin === 'app') options.notifySourceData?.(owner.itemId)
      changed(owner.itemId)
    }
  }, async (entry, owner) => {
    const extension = options.extensions.get(owner.extensionId)
    const source = extension?.declaration.sources?.[owner.sourceId]
    if (!source || source.kind === 'mcp') return entry.fingerprint
    const installed = source && await extension?.readSourceContract?.(source.contract)
    const raw = installed && source.kind !== 'document' ? contractOnSheet(installed, (await store.tryItem(owner.itemId, false))?.file.sources?.[owner.sourceId]) : installed
    if (!source || !raw || !(await grants()).has(entry.path) || realpathSync(entry.path) !== entry.path) return entry.fingerprint
    if (source.kind !== 'markdown-folder' && isDataless(entry.path)) return entry.fingerprint
    try {
      const folder = await extension?.installedCodeFolder?.()
      const c = extension?.declaration.customSources?.[owner.sourceId] && folder ? customConnector(folder, source, entry.path, JSON.parse(raw)) : openFileSource(entry.path, source, source.kind === 'document' ? {} : JSON.parse(raw), folder)
      // Only compared with what was shown before: an unchanged file needn't be read again, and a
      // changed one is parsed in the worker first (parseJobs.ts).
      if (!extension?.declaration.customSources?.[owner.sourceId]) await warmParsedSources([{ path: entry.path, source, contract: source.kind === 'document' ? {} : JSON.parse(raw) }])
      // A sheet added that looks like the one in use is a change too: its offer follows the notice's Refresh (REQ-031.9).
      const current = sheetInUse(source, entry.path, raw)
      const alike = async () => current && 'headings' in c ? lookAlikeGroups(await (c as { headings(): Promise<Record<string, string[]>> }).headings()).find(group => group.includes(current)) ?? [] : []
      const result = await forDisplay(async () => [await c.read(), await c.check(), 'values' in c && await c.values?.(), 'allowed' in c && await c.allowed?.(), ...(current ? [await alike()] : [])])
      return createHash('sha256').update(JSON.stringify(result)).digest('hex')
    } catch (error) {
      if (error instanceof SourceError) return JSON.stringify([error.code, error.message, error.details])
      throw error
    }
  })
  // A wait for a cloud placeholder starting or ending changes the band of each item on that file.
  const placeholderChanged = (path: string) => {
    if (options.local === false) return
    for (const entry of registry.list()) if (entry.path === path) for (const owner of entry.owners) changed(owner.itemId)
  }
  placeholderEvents.on('change', placeholderChanged)
  const startWatch = async () => { if (watches) await watches.sync(await grants()) }
  async function checkExamples(itemId: string, known?: KnownExtension, notify = true) {
    if (!known?.installedCodeFolder || !known.declaration.sources || !known.installed) return
    const { folder, bindings } = await methods.sourceContext(itemId)
    const ids = Object.keys(known.declaration.sources).filter(id => known.declaration.sources![id].kind !== 'mcp')
    if (!ids.length || !ids.every(id => Object.hasOwn(bindings, id)) || ids.every(id => bindings[id].tested)) return
    try {
      const codeFolder = await known.installedCodeFolder()
      for (const id of ids) if (known.declaration.sources![id].kind !== 'markdown-folder') await waitForDownload(bindings[id].path)
      for (const id of ids) initializeSideFile(options.workspacePath, itemId, known.declaration, codeFolder, id)
      // Once per version and file, never per write: a custom connector's round trip and sabotage
      // run on a copy of the connected file, beside the examples (REQ-023 criterion 2).
      for (const id of ids) {
        const source = known.declaration.sources![id]
        if (source.kind !== 'mcp' && known.declaration.customSources?.[id]) await proveConnector(codeFolder, source, bindings[id].path, id)
      }
      const started = Date.now()
      await checkItemExamples(known.declaration, codeFolder, bindings, { root: options.workspacePath, itemId, folder })
      store.logger.info?.(`Source examples passed for ${itemId} in ${Math.round((Date.now() - started) / 1000)} s`)
    } catch (error) {
      await options.exampleFailure?.(known.id, error instanceof Error ? error.message : String(error))
      throw error
    }
    registry.markExamples(itemId, known.version, bindings)
    if (notify) changed(itemId)
  }
  function noticeOwnEdit(itemId: string) {
    if (!options.isOpen?.(itemId)) return
    const pending = notices.get(itemId) ?? new Set<string>()
    pending.add('own')
    notices.set(itemId, pending)
    changed(itemId)
  }
  function forgetItem(itemId: string) {
    options.mcpGrants?.forgetItem(itemId)
    if (options.local === false) return
    registry.disconnectItem(itemId)
    notices.delete(itemId)
    serverProblems.delete(itemId)
  }
  /** The band about a change stopped part way through stays with the item until the user dismisses
   *  it, across restarts. Kept once per change: a crash before its journal was rewritten settles it again. */
  async function keepInterruptedNotice(itemId: string, notice: InterruptedChangeNotice) {
    const loaded = await store.tryItem(itemId, false)
    if (!loaded || loaded.file.interruptedChanges?.some(kept => kept.change === notice.change)) return
    loaded.file.interruptedChanges = [...loaded.file.interruptedChanges ?? [], notice]
    await store.writeItemFile(loaded)
  }
  async function dismissInterruptedChanges(itemId: string) {
    await store.lock(itemId, async () => {
      const loaded = await store.tryItem(itemId, false)
      if (!loaded?.file.interruptedChanges?.length) return
      delete loaded.file.interruptedChanges
      await store.writeItemFile(loaded)
    })
    changed(itemId)
  }
  /** Settles one of an item's interrupted changes, for a caller that holds the item's lock. Settled
   *  on the folder as it is: an upgrade would rebuild it from the half-written files. */
  async function settleChange(item: string, change: string) {
    const { folder, bindings, file } = await methods.sourceContext(item, { upgrade: false })
    const declared = options.extensions.get(file.extension)?.declaration.sources ?? {}
    const settled = await recoverInterruptedChange({ workspaceRoot: options.workspacePath, itemId: item, itemFolder: folder,
      by: { kind: 'user' }, bindings, trackRecordWrite: (path, fingerprint) => store.trackFingerprint(path, fingerprint),
      missingNames: Object.fromEntries(Object.entries(file.sources ?? {}).map(([id, source]) => [id, basename(source.path)])),
      sourceTitles: Object.fromEntries(Object.entries(declared).map(([id, source]) => [id, source.title])) }, change)
    if (settled?.notice) {
      await keepInterruptedNotice(item, settled.notice)
      store.logger.warn(`[sources] ${interruptedChangeText(englishT, [settled.notice])} (${change})`)
    }
    if (settled) changed(item)
  }
  /** A write the app stopped part way through, before it last quit or crashed, is settled before
   *  anything reads the sources: the copies it left are cleared away, then what it changed is put
   *  back. (A copy may still be a second name of a file just added, which nothing then writes.) */
  async function recoverInterruptedWrites() {
    if (options.local === false) return
    const beside = [...registry.list().map(entry => entry.path), ...store.registry.all().map(([, entry]) => join(store.registry.folderOf(entry), RECORDS_DIR))]
    for (const path of beside) {
      try { removeLeftoverCopies(path) } catch (error) { store.logger.warn('[sources] could not clear the copies beside ' + path, error) }
    }
    for (const { change, item } of interruptedSourceChanges(options.workspacePath)) {
      try { await store.lock(item, () => settleChange(item, change)) }
      catch (error) { store.logger.error(`[sources] could not settle the unfinished change ${change}`, error) }
    }
  }
  /** For a caller that holds the item's lock: an item whose own records hold part of a change that
   *  was never finished is never rebuilt from them, so the change is settled first, or this throws. */
  async function settleOwnRecords(item: string) {
    if (options.local === false) return
    const unfinished = () => interruptedSourceChanges(options.workspacePath).filter(one => one.item === item && one.ownRecords)
    for (const { change } of unfinished()) await settleChange(item, change)
    if (unfinished().length) throw new SourceError('write-failed', { key: 'sources:recovery.unfinished' })
  }
  /** An action on own records waits for nothing of an earlier one that couldn't put a record back:
   *  that change is settled first. */
  async function settleKept(item: string) {
    if (options.local !== false && hasKeptChange(options.workspacePath, item)) await settleOwnRecords(item)
  }
  /** A document source the extension took over from its own records starts from the item's existing
   *  attachment, as its declaration says, until the user locates the original (INV-06: the user's
   *  own attachment, never a guess). Settled once per source: a later disconnect is the user's choice. */
  async function connectStandIns(extensionId?: string, itemId?: string) {
    const ids = extensionId ? [extensionId] : [...new Set([...store.registry.all()].map(([, entry]) => entry.extension))]
    for (const known of ids.map(id => options.extensions.get(id))) {
      if (!known?.installed || !known.installedCodeFolder) continue
      const standIns = Object.entries(known.declaration.sources ?? {}).flatMap(([sourceId, source]) =>
        source.kind === 'document' && source.standIn ? [{ sourceId, source, standIn: source.standIn }] : [])
      if (!standIns.length) continue
      const folder = await known.installedCodeFolder()
      for (const [id, entry] of store.registry.all()) if (entry.extension === known.id && (!itemId || itemId === id)) await store.lock(id, async () => {
        for (const { sourceId, source, standIn } of standIns) {
          const item = await store.tryItem(id, false)
          if (!item || item.file.standInsSettled?.includes(sourceId) || item.file.sources?.[sourceId]) continue
          const selection = await attachmentStandIn(options.fs, item.folder, options.workspacePath, await grants(), standIn, source.formats)
          if (!selection) continue
          try { await checkSourceFile(selection.path, source, {}, folder) }
          catch (error) { store.logger.warn(`Could not open the existing attachment for ${source.title} in ${id}`, error); continue }
          if (selection.attached) await options.approveStandIn!(selection.path)
          const owner = { extensionId: known.id, itemId: id, sourceId, access: 'read' as const }
          const connected = registry.connect(selection.path, owner)
          item.file.sources = { ...item.file.sources, [sourceId]: { entryId: connected.id, path: connected.path, access: 'read' } }
          item.file.standInsSettled = [...item.file.standInsSettled ?? [], sourceId]
          try { await store.writeItemFile(item) } catch (error) { registry.disconnect(owner); throw error }
          changed(id)
        }
      })
    }
  }
  async function reconcileSources(extensionId?: string, itemId?: string) {
    if (options.local === false) return
    if (options.approveStandIn) await connectStandIns(extensionId, itemId)
    const ids = new Set(registry.list().flatMap(row => row.owners.filter(o => (!extensionId || o.extensionId === extensionId) && (!itemId || o.itemId === itemId)).map(o => o.itemId)))
    for (const id of ids) await store.lock(id, async () => {
      const item = await store.tryItem(id, false)
      if (!item) return
      if (!item.known?.installed) { forgetItem(id); changed(id); return }
      try { await checkExamples(id, item.known) } catch (error) { store.logger.warn('Source examples failed for ' + id, error) }
    })
    await startWatch()
  }
  /** Each sheet's headings in a source's workbook, from the parse a read keeps. */
  async function sheetHeadings(path: string, source: import('../../shared/actionSchema').FileSourceDeclaration, contract: string) {
    const engine = openFileSource(path, source, JSON.parse(contract)) as { headings?: () => Promise<Record<string, string[]>> }
    return forDisplay(() => engine.headings!())
  }
  /** The look-alike sheet a source is asked about, and what it needs, or a refusal (REQ-031.9). */
  async function lookAlikeTarget(itemId: string, sourceId: string, sheet: string) {
    const item = await store.item(itemId)
    if (options.local === false) throw new SourceError('no-access', { key: 'extensions:itemSources.chooseFile' })
    if (store.readOnly(item)) throw new SourceError('read-only', { key: 'extensions:itemSources.itemReadOnlySources', params: { name: item.file.name } })
    const source = item.known?.declaration.sources?.[sourceId], binding = item.file.sources?.[sourceId]
    const offer = binding?.lookAlike?.find(one => one.sheet === sheet && (one.answer === 'offered' || one.answer === 'failed'))
    if (!source || source.kind === 'mcp' || !binding || !offer)
      throw new SourceError('bad-args', { key: 'extensions:itemSources.lookAlikeNotOffered', params: { sheet: String(sheet), title: source?.title ?? sourceId } })
    return { item, source, binding, offer }
  }
  const methods: Pick<WorkspaceItems, SourceMethods> = {
    reportMcpStatus(itemId, id, problem) {
      const previous = serverProblems.get(itemId) ?? new Map()
      if (JSON.stringify(previous.get(id)) === JSON.stringify(problem)) return
      if (problem) previous.set(id, problem)
      else previous.delete(id)
      if (previous.size) serverProblems.set(itemId, previous)
      else serverProblems.delete(itemId)
      changed(itemId)
    },
    clearSourceNotice(itemId) { if (notices.delete(itemId)) changed(itemId) },
    async sourceRows(itemId) {
      const { folder, file, known } = await store.item(itemId)
      const rows: ItemSourceRow[] = []
      const declared = Object.entries(known?.declaration.sources ?? {})
      const entries = declared.length && options.local !== false ? registry.list() : []
      const approved = declared.length ? await grants() : new Set<string>()
      for (const [id, source] of declared) {
        if (source.kind === 'mcp') {
          const server = approvedServer(file, id)
          rows.push({ id, kind: 'mcp', title: source.title, meaning: source.meaning, server, serverProblem: serverProblems.get(itemId)?.get(id), path: null,
            canWrite: source.access === 'read-write', access: server?.access ?? source.access, state: server ? 'connected' : 'unconnected',
            formats: [], unavailableActions: Object.values(known?.declaration.actions ?? {}).filter(a => a.uses.includes(id)).map(a => a.title) })
          continue
        }
        const binding = file.sources?.[id]
        const entry = entries.find(e => e.id === binding?.entryId && e.path === binding.path && e.owners.some(o => o.extensionId === file.extension && o.itemId === itemId && o.sourceId === id))
        const path = entry?.path ?? null
        let present = false
        if (path && approved.has(path)) try { present = realpathSync(path) === path } catch { /* A removed file stays available to Locate. */ }
        const canWrite = source.access === 'read-write' && extname(path ?? '').toLowerCase() !== '.ods'
        const row: ItemSourceRow = { id, kind: source.kind === 'markdown-folder' ? 'folder' : 'file', title: source.title, meaning: source.meaning, path, canWrite,
          standIn: source.kind === 'document' && !!source.standIn && !!path?.startsWith(join(folder,'files') + '/'),
          outsideChange: notices.get(itemId)?.has(id) || undefined, formats: sourceFileExtensions(source.kind, source.formats ?? []), state: !binding ? 'unconnected' : present ? 'connected' : 'missing',
          access: canWrite ? binding?.access ?? source.access : 'read', unavailableActions: Object.values(known?.declaration.actions ?? {}).filter(a => a.uses.includes(id)).map(a => a.title) }
        if (present && path) {
          const installed = await known?.readSourceContract?.(source.contract)
          const raw = installed && source.kind !== 'document' ? contractOnSheet(installed, binding) : installed
          const codeFolder = await known?.installedCodeFolder?.()
          if (raw) try { row.issue = await forDisplay(() => sourceIssue(path, source, raw, canWrite, codeFolder)) } catch (error) {
            if (!existsSync(path)) row.state = 'missing'
            else store.logger.warn('Could not check ' + source.title, error)
          }
          if (row.issue && raw) row.contract = raw
          const current = raw && binding?.lookAlike?.length ? sheetInUse(source, path, raw) : null
          if (current && !row.issue) try { row.lookAlike = lookAlikeOffer(binding!, await sheetHeadings(path, source, raw!), current) }
          catch (error) { store.logger.warn('Could not look at the sheets of ' + source.title, error) }
        }
        if (entry && !present && approved.has(entry.path)) {
          const installed = await known?.readSourceContract?.(source.contract)
          const raw = installed && source.kind !== 'document' ? contractOnSheet(installed, binding) : installed
          const codeFolder = await known?.installedCodeFolder?.()
          if (raw) row.suggestion = await forDisplay(() => findSource(entry, source, source.kind === 'document' ? {} : JSON.parse(raw), codeFolder))
        }
        rows.push(row)
      }
      const data = known?.declaration.data
      const kinds = data?.itemKinds[file.kind]?.records.map(id => data.recordKinds[id]).filter(Boolean) ?? []
      if (kinds.length) {
        const plurals = kinds.map(k => k.plural)
        const label = new Intl.ListFormat('en', { type: 'conjunction' }).format(plurals)
        rows.push({ id: 'own', kind: 'own', outsideChange: notices.get(itemId)?.has('own') || undefined, title: label.charAt(0).toUpperCase() + label.slice(1),
          meaning: t('extensions:itemSources.keptBy', { name: known?.name ?? file.extension }), path: folder, state: 'connected',
          access: 'read-write', canWrite: false, formats: [], unavailableActions: [] })
      }
      return rows
    },

    async sourceContext(itemId, { upgrade = true } = {}) {
      const { folder, file, known } = await store.item(itemId, upgrade)
      const bindings: Record<string, ItemSourceBinding & { tested: boolean; lastAppFingerprint?: string }> = Object.create(null)
      if (file.mcpSources) file.mcpSources = Object.fromEntries(Object.keys(file.mcpSources).flatMap(id => {
        const granted = approvedServer(file, id)
        return granted ? [[id, granted]] : []
      }))
      if (!file.sources || options.local === false) return { folder, file, bindings }
      const approved = await grants()
      const entries = registry.list()
      for (const [sourceId, binding] of Object.entries(file.sources)) {
        const source = known?.declaration.sources?.[sourceId]
        if (!source || source.kind === 'mcp' || !approved.has(binding.path)) continue
        const entry = entries.find(e => e.id === binding.entryId && e.path === binding.path)
        const owner = entry?.owners.find(o => o.extensionId === file.extension && o.itemId === itemId && o.sourceId === sourceId)
        if (!owner) continue
        try { if (realpathSync(binding.path) !== binding.path) continue } catch { continue }
        bindings[sourceId] = { ...binding, access: source.access === 'read' || owner.access !== 'read-write' ? 'read' : binding.access,
          ...(entry?.lastWriter === 'app' && {lastAppFingerprint: entry.fingerprint}),
          tested: known?.version !== undefined && owner.testedVersion === known.version }
      }
      return { folder, file, bindings }
    },

    observeSourceWrite(entryId) {
      if (options.local === false) return
      const entry = registry.list().find(e => e.id === entryId)
      if (!entry) return
      announceSourceWrite(observeShownSource(entry.path))
    },

    async mcpChoices(itemId, sourceId) {
      const item = await store.item(itemId)
      const source = item.known?.declaration.sources?.[sourceId]
      return source?.kind === 'mcp' ? await options.mcpChoices?.(source) ?? [] : []
    },
    connectMcpSource: (itemId, sourceId, selection) => store.lock(itemId, async () => {
      const item = await store.item(itemId)
      if (store.readOnly(item)) throw new SourceError('read-only', { key: 'extensions:itemSources.itemReadOnly', params: { name: item.file.name } })
      const source = item.known?.declaration.sources?.[sourceId]
      if (source?.kind !== 'mcp') throw new SourceError('no-access', { key: 'extensions:itemSources.chooseServerSource' })
      const binding = bindMcpSource(source, selection, await options.mcpChoices?.(source) ?? [])
      if (!options.mcpGrants) throw new SourceError('no-access', { key: 'extensions:itemSources.cannotSaveServer' })
      item.file.mcpSources = { ...item.file.mcpSources, [sourceId]: binding }
      serverProblems.get(itemId)?.delete(sourceId)
      await store.writeItemFile(item)
      options.mcpGrants.set(item.file.extension, itemId, sourceId, binding)
      changed(itemId)
    }),
    connectSource: (itemId, sourceId, path, access, create = false, test = true) => store.lock(itemId, async () => {
      if (options.local === false || !(await grants()).has(path) || (create ? join(realpathSync(dirname(path)), basename(path)) : realpathSync(path)) !== path)
        throw new SourceError('no-access', { key: 'extensions:itemSources.chooseFile' })
      const item = await store.item(itemId)
      if (store.readOnly(item)) throw new SourceError('read-only', { key: 'extensions:itemSources.itemReadOnlySources', params: { name: item.file.name } })
      const source = item.known?.declaration.sources?.[sourceId]
      if (source?.kind === 'mcp') throw new SourceError('no-access', { key: 'extensions:itemSources.chooseServerData' })
      const raw = source && await item.known?.readSourceContract?.(source.contract)
      if (!source || !raw) throw new SourceError('contract', { key: 'extensions:itemSources.contractMissing' })
      if (access !== 'read' && access !== 'read-write') throw new SourceError('no-access', { key: 'extensions:itemSources.chooseAccess' })
      const allowed = source.access === 'read' || extname(path).toLowerCase() === '.ods' ? 'read' : access
      // The same file again keeps the sheet the item uses and what it was asked about (REQ-031.9).
      const { entryId: _entry, path: was, access: _access, ...sheets } = item.file.sources?.[sourceId] ?? { entryId: '', path: '', access: allowed }
      const same = was === path ? sheets : {}
      const contract = source.kind === 'document' ? {} : JSON.parse(contractOnSheet(raw, same))
      if (create) await createSourceFile(path, source, contract)
      else if (source.kind !== 'markdown-folder') await waitForDownload(path)
      const codeFolder = await item.known?.installedCodeFolder?.()
      await checkSourceFile(path, source, contract, codeFolder)
      if (item.known?.installedCodeFolder) initializeSideFile(options.workspacePath, itemId, item.known.declaration, await item.known.installedCodeFolder(), sourceId)
      const owner = { extensionId: item.file.extension, itemId, sourceId, access: allowed }
      const previous = registry.list().find(e => e.owners.some(o => o.extensionId === owner.extensionId && o.itemId === itemId && o.sourceId === sourceId))
      // Connected and tested like this already: connecting it again leaves it tested.
      const held = !create && was === path && _access === allowed && previous?.path === path
        && previous.owners.some(o => o.itemId === itemId && o.sourceId === sourceId && o.access === allowed && o.testedVersion !== undefined && o.testedVersion === item.known?.version)
      const current = !same.sheets ? sheetInUse(source, path, JSON.stringify(contract)) : null
      // A new workbook's sheets now, so a sheet added later can be told from these.
      const seen = current ? { sheets: Object.keys(await sheetHeadings(path, source, JSON.stringify(contract))) } : {}
      const entry = registry.connect(path, owner)
      const binding: ItemSourceBinding = { entryId: entry.id, path: entry.path, access: allowed, ...same, ...seen }
      item.file.sources = { ...item.file.sources, [sourceId]: binding }
      if (source.kind === 'document' && source.standIn && !item.file.standInsSettled?.includes(sourceId)) item.file.standInsSettled = [...item.file.standInsSettled ?? [], sourceId]
      try { await store.writeItemFile(item) } catch (error) {
        registry.restoreOwner(owner, previous)
        throw error
      }
      if (held) registry.markExamples(itemId, item.known?.version, { [sourceId]: binding })
      else registry.markExamples(itemId, undefined)
      await startWatch()
      try { if (test) await checkExamples(itemId, item.known, false) } finally { changed(itemId) }
      return binding
    }),

    /** The extension's tests on the item's connected files, once, after several were connected. */
    testSources: itemId => store.lock(itemId, async () => {
      const item = await store.item(itemId)
      if (options.local === false) return
      try { await checkExamples(itemId, item.known, false) } finally { changed(itemId) }
    }),

    /** The user refreshed: each workbook source looks for a newer look-alike sheet (REQ-031.9). */
    offerLookAlikeSheets: itemId => store.lock(itemId, async () => {
      if (options.local === false) return
      const item = await store.tryItem(itemId, false)
      if (!item?.file.sources) return
      const approved = await grants()
      let changes = false
      for (const [sourceId, binding] of Object.entries(item.file.sources)) {
        const source = item.known?.declaration.sources?.[sourceId]
        if (!source || source.kind === 'mcp' || !approved.has(binding.path) || !existsSync(binding.path)) continue
        const installed = await item.known?.readSourceContract?.(source.contract)
        const raw = installed && source.kind !== 'document' ? contractOnSheet(installed, binding) : null
        const current = raw && sheetInUse(source, binding.path, raw)
        if (!current) continue
        try {
          const next = lookedAtSheets(binding, await sheetHeadings(binding.path, source, raw), current)
          if (next) { item.file.sources[sourceId] = next; changes = true }
        } catch (error) { if (!(error instanceof SourceError)) throw error }
      }
      if (!changes) return
      await store.writeItemFile(item)
      changed(itemId)
    }),

    /** Switch to it: the extension's tests run on the new sheet, on copies, and only when they pass
     *  does the item use it. Nothing is written to the workbook; the item's own data stays. */
    switchToLookAlikeSheet: (itemId, sourceId, sheet) => store.lock(itemId, async () => {
      const { item, source, binding, offer } = await lookAlikeTarget(itemId, sourceId, sheet)
      const raw = await item.known?.readSourceContract?.(source.contract)
      if (!raw) throw new SourceError('contract', { key: 'extensions:itemSources.contractMissing' })
      const current = sheetInUse(source, binding.path, contractOnSheet(raw, binding)) ?? sheet
      const candidate = { ...binding, sheet }
      const context = await methods.sourceContext(itemId)
      if (!context.bindings[sourceId] || !item.known?.installed || !item.known.installedCodeFolder)
        throw new SourceError('source-missing', { key: 'extensions:itemSources.lookAlikeNotOffered', params: { sheet, title: source.title } })
      try {
        const codeFolder = await item.known.installedCodeFolder()
        await checkSourceFile(binding.path, source, JSON.parse(contractOnSheet(raw, candidate)), codeFolder)
        const bindings = { ...context.bindings, [sourceId]: { ...context.bindings[sourceId], sheet } }
        await checkItemExamples(item.known.declaration, codeFolder, bindings, { root: options.workspacePath, itemId, folder: context.folder })
      } catch (error) {
        if (!(error instanceof SourceError)) throw error
        const reason: SourceMessage = error.ref ? { key: error.ref.key, ...(error.ref.params && { params: error.ref.params }) } : { key: 'extensions:itemSources.lookAlikeReason', params: { reason: error.message } }
        offer.answer = 'failed'
        offer.failure = reason
        await store.writeItemFile(item)
        changed(itemId)
        throw new SourceError(error.code, { key: 'extensions:itemSources.lookAlikeFailed', params: { sheet, current, name: item.file.name, reason: error.message } }, { reason })
      }
      offer.answer = 'switched'
      delete offer.failure
      item.file.sources![sourceId] = { ...candidate, lookAlike: binding.lookAlike }
      await store.writeItemFile(item)
      registry.markExamples(itemId, item.known?.version, { [sourceId]: binding })
      await startWatch()
      changed(itemId)
      // Every open panel of the item shows the new sheet's data at once, as after a Refresh.
      options.notifySourceData?.(itemId)
    }),

    /** A connected workbook source's sheets, read only: the engine's discovery on the sheet the item
     *  uses, that sheet, and the look-alike sheet waiting for an answer (REQ-031.9). */
    async sourceSheets(itemId, sourceId) {
      const item = await store.item(itemId)
      const source = item.known?.declaration.sources?.[sourceId], binding = item.file.sources?.[sourceId]
      if (!source) throw new SourceError('bad-args', { key: 'sources:sheets.unknownSource', params: { name: item.file.name, source: sourceId } })
      if (source.kind === 'mcp' || !binding) throw new SourceError('no-file', { key: 'sources:sheets.notConnected', params: { title: source.title } })
      const installed = await item.known?.readSourceContract?.(source.contract)
      if (!installed) throw new SourceError('contract', { key: 'extensions:itemSources.contractMissing' })
      const raw = contractOnSheet(installed, binding)
      const sheet = sheetInUse(source, binding.path, raw)
      if (!sheet) throw new SourceError('bad-args', { key: 'sources:sheets.notOnSheet', params: { title: source.title } })
      if (!(await grants()).has(binding.path)) throw new SourceError('no-access', { key: 'sources:sheets.notChosen', params: { file: basename(binding.path) } })
      if (!existsSync(binding.path)) throw new SourceError('no-file', { key: 'sources:sheets.missing', params: { file: basename(binding.path) } })
      const found = await sourceDiscovery(binding.path, source, JSON.parse(raw))
      const offer = lookAlikeOffer(binding, await sheetHeadings(binding.path, source, raw), sheet)
      return { item: { id: item.id, name: item.file.name }, source: sourceId, file: basename(binding.path), path: binding.path, sheet, ...found,
        ...(offer && { offered: { sheet: offer.sheet, ...(offer.failure && { failure: sourceText(offer.failure) }) } }) }
    },

    /** A workbook the user chose, before there is a contract (REQ-007.8): its sheets and which look alike. */
    async fileSheets(path, headerRow) {
      let chosen: string
      try { chosen = realpathSync(path) } catch { throw new SourceError('no-file', { key: 'sources:sheets.missing', params: { file: basename(path) } }) }
      if (!(await grants()).has(chosen)) throw new SourceError('no-access', { key: 'sources:sheets.notChosen', params: { file: basename(path) } })
      return { path: chosen, ...(await workbookSheets(chosen, headerRow)) }
    },

    /** Keep using the sheet in use, or Dismiss after a failed Switch: not asked about that sheet again. */
    keepSheet: (itemId, sourceId, sheet) => store.lock(itemId, async () => {
      const { item, offer } = await lookAlikeTarget(itemId, sourceId, sheet)
      offer.answer = 'kept'
      delete offer.failure
      await store.writeItemFile(item)
      changed(itemId)
    }),

    disconnectSource: (itemId, sourceId) => store.lock(itemId, async () => {
      const item = await store.item(itemId)
      if (store.readOnly(item)) throw new SourceError('read-only', { key: 'extensions:itemSources.itemReadOnly', params: { name: item.file.name } })
      if (item.file.mcpSources?.[sourceId]) {
        options.mcpGrants?.set(item.file.extension, itemId, sourceId)
        delete item.file.mcpSources[sourceId]
        await store.writeItemFile(item)
        changed(itemId)
        return
      }
      if (!item.file.sources?.[sourceId]) return
      const current = item.file.sources[sourceId]!
      await withSourceHolds(existsSync(current.path) ? [current.path] : [], async () => {
        delete item.file.sources![sourceId]
        await store.writeItemFile(item)
        registry.disconnect({ extensionId: item.file.extension, itemId, sourceId })
        registry.markExamples(itemId, undefined)
        await startWatch()
        changed(itemId)
      })
    }),
  }
  return { ...methods, reconcileSources, recoverInterruptedWrites, settleOwnRecords, settleKept, dismissInterruptedChanges, forgetItem, noticeOwnEdit, startWatch, closeWatch: async () => { placeholderEvents.off('change', placeholderChanged); await watches?.close() } }
}
