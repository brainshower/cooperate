// Mistakes in what puts a person's files back: the change journal, its recovery at the next start, an
// Undo, and an upgrade over an unfinished change. Each must be caught by the suites it names. This
// code is replayed against whole crashes, which per-mutation runs can't afford (scripts/mutation/*.conf.json).
const snapshots = 'src/main/sources/snapshots.ts', undo = 'src/main/sources/folderUndo.ts', copies = 'src/main/sources/safeWrite.ts'
const runner = 'src/main/actions/runner.ts', records = 'src/main/extensionData/recordsConnector.ts', folder = 'src/main/sources/engines/markdownFolder/markdownFolder.ts'
const workspace = 'src/main/extensionData/workspaceSources.ts', items = 'src/main/extensionData/workspaceItems.ts', upgrades = 'src/main/extensionData/upgrades.ts'
const journal = ['src/main/sources/changeJournal', 'src/main/sources/interruptedWrites'], crashes = ['src/main/sources/changeCrashPoints']
const wiring = ['src/main/extensionData/workspaceSources.test']
const own = ['src/main/extensionData/recordsConnector.test.ts']
const notes = ['src/main/sources/engines/markdownFolder/putBack']
const list = (file, tests, cases) => cases.map(([name, find, replace = '']) => ({ format: 'recovery', file, tests, name, find, replace }))

export default [
  ...list(snapshots, journal, [
    ['the copy isn\'t kept before the swap', '      writeFileSync(savedPath, original?.bytes ?? Buffer.alloc(0), { flag: \'wx\', mode: 0o600 })\n', '      writeFileSync(savedPath, Buffer.alloc(0), { flag: \'wx\', mode: 0o600 })\n'],
    ['the journal isn\'t written before the swap', '    writeJournal(w, this.journal)\n  }\n\n  async finish', '  }\n\n  async finish'],
    ['a finished change stays pending', "    this.journal.state = 'complete'\n", ''],
    ['a saved copy is written back unchecked', "  if (file.before !== ABSENT && fingerprintOf(bytes) !== file.before) throw", '  if (false) throw'],
    ['a file edited since is put back over', "  if (current.fp !== file.after && !(journal.state === 'pending' && current.fp === file.preceding)) {", '  if (false) {'],
    ['a step between two is never put back', " && !(journal.state === 'pending' && current.fp === file.preceding)", ''],
    ['an Undo takes what already holds the old bytes for done, though it was never begun', "(journal.state === 'pending' || journal.undoing) && current.fp === file.before", 'current.fp === file.before'],
    ['an Undo that stopped half way can\'t be finished', "(journal.state === 'pending' || journal.undoing) && current", "journal.state === 'pending' && current"],
    ['an Undo isn\'t marked before its first file', '      writeJournal(workspace, { ...journal, undoing: marked })\n'],
    ['a marked Undo isn\'t looked for at the start', "(j?.state === 'pending' || j?.state === 'complete' && j.undoing)", "j?.state === 'pending'"],
    ['an Undo that couldn\'t be taken back loses its mark', 'notPutBack.length ? { ...journal, undoing: marked } : journal', 'journal'],
    ['an Undo that was taken back keeps its mark', 'notPutBack.length ? { ...journal, undoing: marked } : journal', '{ ...journal, undoing: marked }'],
    ['the first file that can\'t go back ends the recovery', 'catch { left.unshift({ file, name }) }', 'catch (error) { throw error }'],
    ['a file left as it is isn\'t kept in the change', 'const remaining = journal.files.filter(file => !back.includes(file))', 'const remaining: SavedFile[] = []'],
    ['what was left isn\'t logged', 'else if (left.length) await appendChange(w, rest, false)', ''],
    ['an Undo finished at the start isn\'t logged', 'if (undoing) { if (back.length)', 'if (undoing) { if (false)'],
    ['it is logged as someone else\'s', 'by: first.undoing?.by ?? first.by ?? workspace.by', 'by: workspace.by'],
    ['a failed action\'s leftover is dropped', '    if (!left.length) { this.discard(); return [] }', '    if (true) { this.discard(); return [] }'],
    ['the first file that can\'t go back ends a failed action\'s settling', "        if (ours || (error as SourceError).code !== 'no-file') left.unshift(file)", '        throw error'],
    ['files that did go back stay in the kept change', '      writeJournal(w, { ...journal, files: left })', '      writeJournal(w, journal)'],
    ['a file of a source that never landed is called its change', 'if (!ours && ![file.before', 'if (false && ![file.before'],
    ['a kept own record isn\'t remembered', "    if (left.some(file => file.entry === 'records_' + w.itemId)) kept.add(", '    if (false) kept.add('],
    ['a finished change isn\'t opened again', "    if (this.journal.state === 'pending') return true\n", '    return true\n'],
    ['a name in the journal may be a path', " && !/[\\\\/\\0]/.test(name)"],
    ['own records aren\'t found once the kind is gone', "for (const name of file.sources) if (!Object.hasOwn(bindings, name)) {", 'for (const name of [] as string[]) if (!Object.hasOwn(bindings, name)) {'],
  ]),
  ...list(snapshots, crashes, [
    ['files going back after a server refused aren\'t marked', 'if (journal.files.some(file => file.entry !== ownRecords)) writeJournal', 'if (false) writeJournal'],
    ['own records go back with them', 'undoing?.keepOwnRecords ? journal', 'false ? journal'],
    ['a note half way to the Trash keeps its second name', 'if (!prepared && file.trashReceipt) finish', 'if (false) finish'],
  ]),
  ...list(undo, [...journal, 'src/main/sources/folderUndo'], [
    ['a file edited as an Undo runs is removed, or written over', '  if (childState(path).fp !== expected) throw', '  if (false) throw'],
    ['a removed file comes back empty', "      else create(path, original, metadata)", "      else create(path, Buffer.alloc(0), metadata)"],
    ['an added file stays', '      remove(path, current.fp)\n'],
  ]),
  ...list(copies, journal, [
    ['a copy left by a crash stays', '    rmSync(path, { force: true })\n    removed.push(path)', '    removed.push(path)'],
  ]),
  ...list(runner, ['src/main/actions/runnerBoundaryCases', 'src/main/actions/runnerMoments', ...own], [
    ['the journal doesn\'t look at a failed action\'s files', 'if (change && reopened) notBack =', 'if (false) notBack ='],
    ['files go back though the change says it is complete', 'const reopened = !change || change.reopen()', 'const reopened = true'],
  ]),
  ...list(records, own, [
    ['a step that failed is taken not to have landed', ' && onDisk(writing) === next[writing]) written.push(writing)', ' && false) written.push(writing)'],
    ['the first record that can\'t go back keeps the others from it', '      } catch (error) { failures.push(error) }', '      } catch (error) { throw error }'],
    ['one that couldn\'t go back isn\'t said', '    if (failures.length) throw failures[0]\n'],
    ['a record edited in that moment is written over', '        if (now !== wrote[file]) throw', '        if (false) throw'],
  ]),
  ...list(folder, notes, [
    ['a step that failed is taken not to have landed', 'if (failedStepLanded()) throw error'],
    ['the first note that can\'t go back keeps the others from it', 'try { action() } catch (error) { failures.push(error) }', 'action()'],
    ['one that couldn\'t go back isn\'t said', 'if (failures.length) throw failures[0]'],
  ]),
  ...list(workspace, wiring, [
    ['the copies are cleared only beside connected files', ', ...store.registry.all().map(([, entry]) => join(store.registry.folderOf(entry), RECORDS_DIR))'],
    ['nothing is settled at the start', 'for (const { change, item } of interruptedSourceChanges(options.workspacePath)) {\n      try { await', 'for (const { change, item } of []) {\n      try { await'],
    ['a change that can\'t be settled passes for settled', 'if (unfinished().length) throw', 'if (false) throw'],
    ['the band about it isn\'t kept', 'await keepInterruptedNotice(item, settled.notice)'],
  ]),
  ...list(items, wiring, [
    ['an action runs over what an earlier one left', 'await settleKept(id); '],
    ['an upgrade settles nothing', '  store.hooks.settle = settleOwnRecords\n'],
  ]),
  ...list(upgrades, wiring, [
    ['an upgrade runs over an unfinished change', '      await store.hooks.settle?.(itemId)\n'],
    ['an upgrade loses the band about it', '      item = await store.item(itemId, false)\n'],
    ['putting a backup back runs over an unfinished change', '      await store.hooks.settle?.(item.id)\n'],
  ]),
]
