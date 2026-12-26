// Test Plan: pi-agent-panel §4.1.17, pi-agent-panel §4.1.18
import { expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { LOCAL_RUNTIME_ID } from '../../shared/runtimeLocator'
import { createAgentHistory } from './agentHistory'
import { createAgentFileRecorder, singleMove } from './agentFiles'
import { makeTestTemp } from '../../test/testTempFolder'
test('records direct tools irrespective of ignore rules, and settles filtered bash changes', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let callback: ((p: string, kind: string) => void) | undefined
  const off = vi.fn()
  const files = new Map([['/work/.gitignore', '*.log\n!keep.log'], ['/work/old', 'old']])
  const runtime = { id: 'remote', file: { stat: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return { isFile: true } }, readFile: async (p: string) => { if (!files.has(p)) throw new Error('ENOENT'); return files.get(p) }, watch: (_p: string, cb: typeof callback) => { callback = cb; return off } } }
  const recorder = createAgentFileRecorder(history)
  try {
    await recorder.start('a', 'read', 'read', { path: 'secret.log' }, '/work', runtime as never)
    recorder.end('a', 'read')
    expect(history.get('a').files[0]).toMatchObject({ path: '/work/secret.log', marker: 'read', live: undefined })
    await recorder.start('a', 'bash', 'bash', { command: 'build' }, '/work', runtime as never)
    callback!('/work/no.log', 'create'); callback!('/work/keep.log', 'create'); callback!('/work/old', 'update')
    recorder.end('a', 'bash'); expect(off).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(off).not.toHaveBeenCalled()
    expect(history.get('a').files.map(file => file.path).sort()).toStrictEqual(['/work/keep.log', '/work/old', '/work/secret.log'])
    expect(history.get('a').files.find(file => file.path === '/work/old')?.marker).toBe('edit')
  } finally { vi.useRealTimers() }
})
test('keeps internal metadata out of direct and bash file recordings', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let changed!: (file: string, kind: string) => void
  const stat = vi.fn(async () => { throw Error('ENOENT') })
  const runtime = { id: 'remote', file: {
    stat,
    readFile: async () => { throw Error('ENOENT') },
    watch: (_root: string, callback: typeof changed) => { changed = callback; return () => {} },
  } }
  const recorder = createAgentFileRecorder(history)
  try {
    await recorder.start('a', 'internal', 'edit', { path: '.cooperate/workspace.json' }, '/work', runtime as never)
    recorder.end('a', 'internal')
    expect(stat).not.toHaveBeenCalled()
    await recorder.start('a', 'visible', 'write', { path: 'notes.md' }, '/work', runtime as never)
    recorder.end('a', 'visible')
    await recorder.start('a', 'bash', 'bash', { command: 'build' }, '/work', runtime as never)
    changed('/work/.cooperate/workspace.json', 'update')
    changed('/work/src/.pi/extensions/cooperate-hook.ts', 'create')
    changed('/work/session.jsonl.events.jsonl', 'create')
    changed('/work/AGENTS.md', 'update')
    recorder.end('a', 'bash')
    await vi.advanceTimersByTimeAsync(500)
    expect(history.get('a').files.map(file => file.path).sort()).toStrictEqual(['/work/AGENTS.md', '/work/notes.md'])
  } finally { await recorder.dispose(); vi.useRealTimers() }
})
test('handles shell moves across an internal folder without listing the internal path', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let changed!: (file: string, kind: string) => void
  const runtime = { id: 'remote', file: {
    readFile: async () => { throw Error('ENOENT') },
    watch: (_root: string, callback: typeof changed) => { changed = callback; return () => {} },
  } }
  const recorder = createAgentFileRecorder(history)
  async function move(command: string, from: string, to: string) {
    await recorder.start('a', command, 'bash', { command }, '/work', runtime as never)
    changed(`/work/${from}`, 'delete')
    changed(`/work/${to}`, 'create')
    recorder.end('a', command)
    await vi.advanceTimersByTimeAsync(500)
  }
  try {
    history.file('a', '/work/visible.md', 'read', true, { tool: 'read' })()
    await move('mv visible.md .cooperate/visible.md', 'visible.md', '.cooperate/visible.md')
    expect(history.get('a').files).toStrictEqual([])
    await move('mv .cooperate/visible.md returned.md', '.cooperate/visible.md', 'returned.md')
    expect(history.get('a').files).toStrictEqual([expect.objectContaining({ path: '/work/returned.md' })])
    expect(history.get('a').files[0]).not.toHaveProperty('renamedFrom')
  } finally { await recorder.dispose(); vi.useRealTimers() }
})
test('only identifies a single shell move with one source', () => {
  expect(singleMove("git mv -- 'old file' 'new file'", '/work')).toStrictEqual(['/work/old file', '/work/new file'])
  expect(singleMove('mv a b && echo done', '/work')).toBeUndefined()
  expect(singleMove('mv a b c', '/work')).toBeUndefined()
})
test('snapshots local write existence synchronously before a fast tool creates the file', async () => {
  const root = makeTestTemp('direct-write-')
  const history = createAgentHistory()
  const recorder = createAgentFileRecorder(history)
  const stat = vi.fn(async () => {
    await new Promise(resolve => setTimeout(resolve, 20))
    return fs.stat(path.join(root, 'new.md'))
  })
  const runtime = { id: LOCAL_RUNTIME_ID, file: { stat, watch: () => () => {} } }
  try {
    const started = recorder.start('a', 'call', 'write', { path: 'new.md' }, root, runtime as never)
    await fs.writeFile(path.join(root, 'new.md'), 'created immediately')
    await started
    recorder.end('a', 'call')
    expect(stat).not.toHaveBeenCalled()
    expect(history.get('a').files).toStrictEqual([expect.objectContaining({ path: path.join(root, 'new.md'), marker: 'write' })])
  } finally { await recorder.dispose(); await fs.rm(root, { recursive: true, force: true }) }
})
test('uses the Pi host pre-execution observation even after a fast write is already visible in main', async () => {
  const root = makeTestTemp('host-observed-')
  const history = createAgentHistory()
  const recorder = createAgentFileRecorder(history)
  const file = path.join(root, 'new.md')
  const stat = vi.fn(async () => { throw Error('Main must not resample') })
  const runtime = { id: LOCAL_RUNTIME_ID, file: { stat, watch: () => () => {} } }
  try {
    await fs.writeFile(file, 'already written by Pi')
    await recorder.start('a', 'call', 'write', { path: 'new.md' }, root, runtime as never, { path: file, existed: false })
    recorder.end('a', 'call')
    expect(stat).not.toHaveBeenCalled()
    expect(history.get('a').files).toStrictEqual([expect.objectContaining({ path: file, marker: 'write', live: undefined })])
  } finally { await recorder.dispose(); await fs.rm(root, { recursive: true, force: true }) }
})
test('T-U-041 honors nested negation while refusing resurrection through an ignored parent', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let callback: ((p: string, kind: string) => void) | undefined
  const files = new Map([
    ['/work/.gitignore', 'nested/*.log\nblocked/\n'],
    ['/work/nested/.gitignore', '!keep.log\n'],
    ['/work/blocked/.gitignore', '!keep.log\n'],
  ])
  // The fake delivers every event whatever flags it gets, so the real daemon's
  // dot-directory pruning is pinned by the options the recorder passes.
  const watch = vi.fn((_p: string, cb: typeof callback, _options?: unknown) => { callback = cb; return () => {} })
  const runtime = { file: { watch,
    readFile: async (p: string) => { if (!files.has(p)) throw Error('ENOENT'); return files.get(p) },
    stat: async () => { throw Error('ENOENT') } } }
  const recorder = createAgentFileRecorder(history, () => ['generated-*'])
  try {
    await recorder.start('a', 'b', 'bash', { command: 'build' }, '/work', runtime as never)
    callback!('/work/.github/workflows/check.yml', 'create')
    callback!('/work/generated-output/file.ts', 'create')
    callback!('/work/.git/config', 'update')
    callback!('/work/nested/keep.log', 'create')
    callback!('/work/nested/drop.log', 'create')
    callback!('/work/blocked/keep.log', 'create')
    recorder.end('a', 'b')
    await vi.advanceTimersByTimeAsync(500)
    expect(history.get('a').files.map(file => file.path)).toStrictEqual(expect.arrayContaining(['/work/nested/keep.log', '/work/.github/workflows/check.yml']))
    expect(history.get('a').files).toHaveLength(2)
    expect(watch).toHaveBeenCalledWith('/work', expect.any(Function), expect.objectContaining({ includeHidden: true }))
  } finally { await recorder.dispose(); vi.useRealTimers() }
})
test('drains a bash watcher and ignores a late direct-file stat after abort', async () => {
  const history = createAgentHistory()
  let release!: () => void
  const stat = new Promise<void>(resolve => { release = resolve })
  const off = vi.fn()
  const runtime = { file: { stat: async () => { await stat; throw Error('ENOENT') }, watch: () => off } }
  const recorder = createAgentFileRecorder(history)
  const starting = recorder.start('a', 'read', 'write', { path: 'late' }, '/work', runtime as never)
  await recorder.start('a', 'bash', 'bash', { command: 'build' }, '/work', runtime as never)
  await recorder.abort()
  release(); await starting
  expect(off).toHaveBeenCalledExactlyOnceWith()
  expect(history.get('a').files).toStrictEqual([])
})
test('settles observed bash changes through the 500ms window before abort closes the watcher', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let callback: ((path: string, kind: string) => void) | undefined
  const off = vi.fn()
  const runtime = { id: 'remote', file: { watch: (_root: string, cb: typeof callback) => { callback = cb; return off },
    readFile: async () => { throw Error('ENOENT') }, stat: async () => { throw Error('ENOENT') } } }
  const recorder = createAgentFileRecorder(history)
  try {
    await recorder.start('a', 'bash-1', 'bash', { command: 'touch done.md' }, '/work', runtime as never)
    callback!('/work/done.md', 'create')
    const stopping = recorder.abort()
    expect(off).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    await stopping
    expect(history.get('a').files).toStrictEqual([expect.objectContaining({ path: '/work/done.md', marker: 'write' })])
    expect(off).toHaveBeenCalledExactlyOnceWith()
  } finally { await recorder.dispose(); vi.useRealTimers() }
})

test('T-U-040 T-U-042 classifies shell deletion, create-then-delete and only unambiguous single-source moves', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory()
  let changed!: (path: string, kind: string) => void
  const off = vi.fn()
  const runtime = { id: 'remote', file: {
    watch: (_root: string, callback: typeof changed) => { changed = callback; return off },
    readFile: async () => { throw Error('ENOENT') }, stat: async () => { throw Error('ENOENT') },
  } }
  const recorder = createAgentFileRecorder(history)
  let call = 0
  async function shell(command: string, events: Array<[string, string]>) {
    const id = `shell-${++call}`
    await recorder.start('actor', id, 'bash', { command }, '/work', runtime as never)
    for (const [file, kind] of events) changed(`/work/${file}`, kind)
    recorder.end('actor', id)
    await vi.advanceTimersByTimeAsync(500)
  }
  try {
    await shell('touch temporary && rm temporary', [['temporary', 'create'], ['temporary', 'delete']])
    expect(history.get('actor').files.find(file => file.path === '/work/temporary')).toMatchObject({ marker: 'write', writeDeleted: true, live: undefined, history: [expect.objectContaining({ kind: 'delete', via: { tool: 'bash', detail: 'touch temporary && rm temporary' } }), expect.objectContaining({ kind: 'write' })] })
    await shell('rm old', [['old', 'delete']])
    expect(history.get('actor').files.find(file => file.path === '/work/old')).toMatchObject({ marker: 'deleted', writeDeleted: false })
    history.file('actor', '/work/source', 'read', true, { tool: 'read' })()
    await shell('mv source target', [['source', 'delete'], ['target', 'create']])
    expect(history.get('actor').files.some(file => file.path === '/work/source')).toBe(false)
    expect(history.get('actor').files.find(file => file.path === '/work/target')).toMatchObject({ marker: 'edit', renamedFrom: '/work/source', history: [expect.objectContaining({ kind: 'rename' }), expect.objectContaining({ kind: 'read' })] })
    history.file('actor', '/work/git-old', 'read', true, { tool: 'read' })()
    await shell('git mv -f git-old git-new', [['git-old', 'delete'], ['git-new', 'create']])
    expect(history.get('actor').files.find(file => file.path === '/work/git-new')).toMatchObject({ renamedFrom: '/work/git-old' })
    await shell('mv a b target-dir/', [['a', 'delete'], ['b', 'delete'], ['target-dir/a', 'create'], ['target-dir/b', 'create']])
    expect(history.get('actor').files.filter(file => ['/work/a', '/work/b'].includes(file.path)).every(file => file.marker === 'deleted')).toBe(true)
    expect(history.get('actor').files.filter(file => file.path.startsWith('/work/target-dir/')).every(file => file.marker === 'write' && !file.renamedFrom)).toBe(true)
    await shell('echo unrelated', [['coincident-old', 'delete'], ['coincident-new', 'create']])
    expect(history.get('actor').files.find(file => file.path === '/work/coincident-old')?.marker).toBe('deleted')
    const coincident = history.get('actor').files.find(file => file.path === '/work/coincident-new')
    expect(coincident).toMatchObject({ marker: 'write' })
    expect(coincident).not.toHaveProperty('renamedFrom')
    changed('/work/too-late', 'create')
    await vi.advanceTimersByTimeAsync(500)
    expect(history.get('actor').files.some(file => file.path === '/work/too-late')).toBe(false)
  } finally { await recorder.dispose(); vi.useRealTimers() }
  expect(off).toHaveBeenCalledExactlyOnceWith()
})

const fakeRuntime = (files: Set<string>, onChange?: (cb: (p: string, kind: string) => void) => void) => ({ id: 'remote', file: {
  stat: async (p: string) => { if (!files.has(p)) throw Error('ENOENT'); return { isFile: true } },
  readFile: async (p: string) => { if (p === '/work/.gitignore') return 'dist/\n'; throw Error('ENOENT') },
  watch: (_root: string, cb: (p: string, kind: string) => void) => { onChange?.(cb); return () => {} },
} })
test('T-U-037 marks read-only, created-then-edited, overwritten files and one live marker per in-flight access', async () => {
  const history = createAgentHistory(); const recorder = createAgentFileRecorder(history)
  const runtime = fakeRuntime(new Set(['/work/seen.md', '/work/old.md']))
  const file = (path: string) => history.get('a').files.find(entry => entry.path === path)
  await recorder.start('a', '1', 'read', { path: 'seen.md' }, '/work', runtime as never); recorder.end('a', '1')
  expect(file('/work/seen.md')).toMatchObject({ marker: 'read', live: undefined })
  await recorder.start('a', '2', 'write', { path: 'new.md' }, '/work', runtime as never); recorder.end('a', '2')
  await recorder.start('a', '3', 'edit', { path: 'new.md' }, '/work', runtime as never, { path: '/work/new.md', existed: true }); recorder.end('a', '3')
  expect(file('/work/new.md')).toMatchObject({ marker: 'write', writeDeleted: false })
  await recorder.start('a', '4', 'write', { path: 'old.md' }, '/work', runtime as never); recorder.end('a', '4')
  expect(file('/work/old.md')?.marker).toBe('edit')
  await recorder.start('a', 'r', 'read', { path: 'old.md' }, '/work', runtime as never)
  expect(file('/work/old.md')?.live).toBe('read')
  await recorder.start('a', 'e', 'edit', { path: 'old.md' }, '/work', runtime as never)
  expect(file('/work/old.md')?.live).toBe('edit')
  recorder.end('a', 'e'); expect(file('/work/old.md')?.live).toBe('read')
  recorder.end('a', 'r'); expect(file('/work/old.md')?.live).toBeUndefined()
  expect(file('/work/seen.md')?.live).toBeUndefined()
  await recorder.dispose()
})
test('T-U-038 grep, find and ls add nothing; a file another actor created mid-session and this agent changes is edit', async () => {
  const history = createAgentHistory(); const recorder = createAgentFileRecorder(history)
  const files = new Set<string>(); const watch = vi.fn()
  const runtime = fakeRuntime(files, watch)
  for (const tool of ['grep', 'find', 'ls']) { await recorder.start('a', tool, tool, { path: 'src', pattern: 'x' }, '/work', runtime as never); recorder.end('a', tool) }
  expect(history.get('a').files).toStrictEqual([]); expect(watch).not.toHaveBeenCalled()
  files.add('/work/shared.md')
  await recorder.start('a', 'w', 'write', { path: 'shared.md' }, '/work', runtime as never); recorder.end('a', 'w')
  expect(history.get('a').files).toStrictEqual([expect.objectContaining({ path: '/work/shared.md', marker: 'edit', writeDeleted: false })])
  await recorder.dispose()
})
test('T-U-039 records named files outside the workspace and inside excluded or ignored folders', async () => {
  const history = createAgentHistory(); const recorder = createAgentFileRecorder(history, () => ['generated-*'])
  const runtime = fakeRuntime(new Set(['/elsewhere/notes.md']))
  await recorder.start('a', '1', 'read', { path: '../elsewhere/notes.md' }, '/work', runtime as never); recorder.end('a', '1')
  await recorder.start('a', '2', 'write', { path: 'generated-out/file.ts' }, '/work', runtime as never); recorder.end('a', '2')
  await recorder.start('a', '3', 'edit', { path: 'dist/bundle.js' }, '/work', runtime as never); recorder.end('a', '3')
  await recorder.start('a', '4', 'write', { path: '.git/info/exclude' }, '/work', runtime as never); recorder.end('a', '4')
  expect(Object.fromEntries(history.get('a').files.map(file => [file.path, file.marker]))).toStrictEqual({
    '/elsewhere/notes.md': 'read', '/work/generated-out/file.ts': 'write', '/work/dist/bundle.js': 'write', '/work/.git/info/exclude': 'write' })
  await recorder.dispose()
})
test('T-U-114 keeps five newest file events with via, cuts bash commands at 60 and carries history through rename', async () => {
  vi.useFakeTimers()
  const history = createAgentHistory(); const recorder = createAgentFileRecorder(history)
  let changed!: (p: string, kind: string) => void
  const runtime = fakeRuntime(new Set(['/work/old.md']), cb => { changed = cb })
  const file = (path: string) => history.get('a').files.find(entry => entry.path === path)
  let n = 0
  const direct = async (tool: string, p: string) => { const id = `d${++n}`; await recorder.start('a', id, tool, { path: p }, '/work', runtime as never); recorder.end('a', id) }
  const shell = async (command: string, events: Array<[string, string]>) => {
    const id = `s${++n}`; await recorder.start('a', id, 'bash', { command }, '/work', runtime as never)
    for (const [p, kind] of events) changed(`/work/${p}`, kind)
    recorder.end('a', id); await vi.advanceTimersByTimeAsync(500)
  }
  try {
    await direct('write', 'made.md')
    await shell('rm made.md', [['made.md', 'delete']])
    expect(file('/work/made.md')?.history.map(event => [event.kind, event.via])).toStrictEqual([
      ['delete', { tool: 'bash', detail: 'rm made.md' }], ['write', { tool: 'write' }]])
    await direct('read', 'old.md'); await vi.advanceTimersByTimeAsync(1)
    await direct('edit', 'old.md'); await vi.advanceTimersByTimeAsync(1)
    const target = 'renamed-with-a-deliberately-long-name-past-sixty-chars.md'
    const command = `mv old.md ${target}`
    await shell(command, [['old.md', 'delete'], [target, 'create']])
    expect(file('/work/old.md')).toBeUndefined()
    const renamed = file(`/work/${target}`)!
    expect(renamed).toMatchObject({ renamedFrom: '/work/old.md', marker: 'edit' })
    expect(renamed.history.map(event => [event.kind, event.via])).toStrictEqual([
      ['rename', { tool: 'bash', detail: command.slice(0, 60) }], ['edit', { tool: 'edit' }], ['read', { tool: 'read' }]])
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(1); await direct('edit', target) }
    expect(file(`/work/${target}`)!.history.map(event => event.kind)).toStrictEqual(['edit', 'edit', 'edit', 'rename', 'edit'])
  } finally { await recorder.dispose(); vi.useRealTimers() }
})

test('phase17 T-I-087 ambient file recordings use the live exclusion list supplied for their workspace',async()=>{
 vi.useFakeTimers()
 const history=createAgentHistory()
 let excluded=['private'],changed!:(file:string,kind:string)=>void
 const runtime={id:'remote',file:{stat:async()=>({isFile:true}),readFile:async()=>'',watch:(_root:string,callback:typeof changed)=>{changed=callback;return()=>{}}}}
 const recorder=createAgentFileRecorder(history,()=>excluded)
 try{
  await recorder.start('a','first','bash',{command:'build'},'/work',runtime as never)
  changed('/work/private/hidden.md','create');changed('/work/public.md','create');recorder.end('a','first')
  await vi.advanceTimersByTimeAsync(500)
  expect(history.get('a').files.map(file=>file.path)).toStrictEqual(['/work/public.md'])
  excluded=[]
  await recorder.start('a','second','bash',{command:'build'},'/work',runtime as never)
  changed('/work/private/now-visible.md','create');recorder.end('a','second');await vi.advanceTimersByTimeAsync(500)
  expect(history.get('a').files.some(file=>file.path==='/work/private/now-visible.md')).toBe(true)
 }finally{await recorder.dispose();vi.useRealTimers()}
})

test('records internal artifact source access for its duration without exposing the internal file', async () => {
  const history = createAgentHistory()
  const recorder = createAgentFileRecorder(history, () => [], async (actor, file, tool) => file === '/work/.cooperate/artifacts/chart/artifact.jsx'
    ? history.resource(actor, { key: 'artifact:art_1', type: 'artifact', name: 'Chart', open: false }, tool === 'read' ? 'read' : 'write', { tool }) : undefined)
  await recorder.start('a', 'call', 'edit', { path: '.cooperate/artifacts/chart/artifact.jsx' }, '/work', { id: 'local' } as never, { path: '/work/.cooperate/artifacts/chart/artifact.jsx', existed: true })
  expect(history.get('a').resources[0]).toMatchObject({ key: 'artifact:art_1', live: 'write' })
  expect(history.get('a').files).toStrictEqual([])
  recorder.end('a', 'call')
  expect(history.get('a').resources[0].live).toBeUndefined()
  await recorder.dispose()
})

// Requirement (draft): When an agent uses several files, the agent history shall list them in the order it
// used them, newest first, however long each file's artifact lookup takes.
// NO-TRACE: Regression for a slow artifact lookup listing an earlier file as the newest.
test('lists files in the order the agent used them when an earlier artifact lookup is slower', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const history = createAgentHistory()
  let finishSlowLookup!: () => void
  const slowLookup = new Promise<void>(resolve => { finishSlowLookup = resolve })
  const recorder = createAgentFileRecorder(history, () => [], async (_actor, file) => {
    if (file === '/work/first.md') await slowLookup
    return undefined
  })
  const use = (name: string, tool: string) => recorder.start('a', name, tool, { path: name }, '/work', { id: 'local' } as never, { path: `/work/${name}`, existed: true })
  try {
    const starts = [use('first.md', 'edit'), use('second.md', 'read')]
    // Give the second lookup every chance to finish before the first.
    await new Promise<void>(resolve => { setImmediate(resolve) })
    vi.setSystemTime(Date.now() + 1000)
    finishSlowLookup()
    await Promise.all(starts)
    expect(history.get('a').files.map(file => file.path)).toStrictEqual(['/work/second.md', '/work/first.md'])
  } finally { await recorder.dispose(); vi.useRealTimers() }
})

// Requirement (draft): When one artifact lookup fails, the agent history shall still record the files used after it.
// NO-TRACE: Failure case of the ordered artifact lookups.
test('records later files after an earlier artifact lookup fails', async () => {
  const history = createAgentHistory()
  const recorder = createAgentFileRecorder(history, () => [], async (_actor, file) => {
    if (file === '/work/first.md') throw new Error('lookup failed')
    return undefined
  })
  const use = (name: string) => recorder.start('a', name, 'read', { path: name }, '/work', { id: 'local' } as never, { path: `/work/${name}`, existed: true })
  const [first, second] = await Promise.allSettled([use('first.md'), use('second.md')])
  expect([first.status, second.status]).toStrictEqual(['rejected', 'fulfilled'])
  expect(history.get('a').files.map(file => file.path)).toStrictEqual(['/work/second.md'])
  await recorder.dispose()
})
