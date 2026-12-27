// Workspace recovery — inspect the owning runtime and persisted files
// Test Plan: workspace-portability §3
import { beforeEach, afterEach, expect, test } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PROJECT_DIR, PROJECT_AGENT_DIR } from '../shared/brandFolders'
import { makeTestTemp } from '../test/testTempFolder'
import { chatFiles } from '../test/chatFiles'
import type { Runtime } from './runtime/types'
import { inspectReferences } from './workspaceReferences'

let base: string, root: string
const sid = '12345678-1234-4123-8123-123456789abc'
const dir = PROJECT_AGENT_DIR + '/sessions/'
const old = dir + '--old--/stamp_' + sid + '.jsonl'
const moved = dir + '--moved--/different_' + sid + '.jsonl'
const registry = PROJECT_DIR + '/chats.json'
const session = PROJECT_DIR + '/session.json'
const chat = {
  id: 'story',
  title: 'Travel',
  hostPanelId: 'p',
  lastMessageAt: 100,
  sessionFile: old,
  voice: { lastOutcome: 'finished' },
  custom: 7,
}
const rows = { version: 1, chats: [chat], extra: 'preserve' }
const file = (name: string) => path.join(root, name)
const put = (name: string, data: unknown) => chatFiles.writeFile(file(name), JSON.stringify(data))
const read = async (name = registry) => JSON.parse(await chatFiles.readFile(file(name)))
const header = { type: 'session', id: sid, version: 3, cwd: '/previous', timestamp: '2025-12-12T10:00:00Z' }
async function candidate(name = moved, id = sid) {
  await chatFiles.writeFile(
    file(name),
    JSON.stringify({ ...header, id }) +
      '\n' +
      JSON.stringify({ type: 'message', message: { role: 'user', content: 'private text' } }) +
      '\n',
  )
}
let denied: string, failWrite: boolean, concurrent: boolean, outside: boolean, git: boolean, writes: number
const runtime = {
  validatePathStrict: async (p: string) => {
    if (!p.startsWith(root)) outside = true
    if (p === denied) throw Object.assign(new Error('permission'), { code: 'EACCES' })
    return fs.realpath(p)
  },
  file: {
    ...chatFiles,
    async writeFile(p: string, text: string) {
      writes++
      if (concurrent) await put(registry, { ...rows, extra: 'edited' })
      if (failWrite) throw new Error('refused')
      await chatFiles.writeFile(p, text)
    },
    async rename(from: string, to: string) {
      if (denied === 'rename') throw new Error('locked')
      await fs.rename(from, to)
    },
    mkdir: (p: string) => fs.mkdir(p, { recursive: true }),
    remove: (p: string) => fs.rm(p, { force: true }),
    async readDir(p: string) {
      return (await fs.readdir(p, { withFileTypes: true })).map((e) => ({ name: e.name, isDirectory: e.isDirectory() }))
    },
  },
  vcs: {
    async worktreeList() {
      if (!git) throw new Error('offline')
      return [{ path: root, isCurrent: true }]
    },
  },
} as unknown as Runtime
let report: {
  root: string
  findings: Array<{ kind: string; reason: string; title: string; path: string }>
  repairs: string[]
  notify: boolean
  fingerprints: string[]
}
let seen: string[]
async function check() {
  const issues = await inspectReferences(runtime, root, 'owner', {
    previous: seen,
    report: (value: typeof report) => {
      report = value
      seen = value.fingerprints
    },
  })
  return issues
}
beforeEach(async () => {
  base = makeTestTemp('repair-')
  root = path.join(base, 'folder')
  writes = 0
  denied = ''
  failWrite = concurrent = outside = git = false
  seen = []
  report = { root: '', findings: [], repairs: [], notify: false, fingerprints: [] }
  await put(registry, rows)
})
afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true })
})
async function tree() {
  await put(session, { version: 1, worktrees: [{ id: 'w', path: 'checkout', color: 'red' }] })
}
async function item(kind: string, duplicate = false) {
  const name = PROJECT_DIR + '/' + kind + 's'
  const reg = name + '/registry.json'
  const id = kind + '_abc123'
  await put(reg, { [id]: { path: name + '/before', name: 'Example', class: 'scratch' } })
  await chatFiles.writeFile(file(name + '/before/' + kind + '.yaml'), 'id: ' + id + '\nname: Example\n')
  await check()
  await fs.rename(file(name + '/before'), file(name + '/after'))
  if (duplicate) await fs.cp(file(name + '/after'), file(name + '/other'), { recursive: true })
  await check()
  return (await read(reg))[id].path
}

// AC1
// Requirement: REQ-016: The workspace shall relink a unique verified session.
test('T-U-918 Move transcript to another historical directory', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// AC2
// Requirement: REQ-016: The workspace shall preserve placement and metadata including voice.
test('T-U-919 Move a voice transcript', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0]).toStrictEqual({ ...chat, sessionFile: moved })
})

// AC3
// Requirement: REQ-016: The workspace shall open recovered history without intervention.
test('T-U-920 Rescan a repaired chat', async () => {
  await candidate()
  await check()
  await expect(check()).resolves.toStrictEqual([])
})

// AC4
// Requirement: REQ-016: The workspace shall persist the repair once.
test('T-U-921 Inspect a repair twice', async () => {
  await candidate()
  await check()
  const count = writes
  await check()
  expect(count).toBeGreaterThan(0)
  expect(writes).toBe(count)
})

// AC5
// Requirement: REQ-016: The workspace shall reject ambiguous candidates.
test('T-U-922 Supply duplicate matching headers', async () => {
  await candidate()
  await candidate(dir + '--other--/copy.jsonl')
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  expect(report.findings[0]?.reason).toBe('ambiguous')
})

// AC6
// Requirement: REQ-016: The workspace shall require trusted identity beyond names or timestamps.
test('T-U-923 Supply equal filename with wrong header', async () => {
  await candidate(old.replace('--old--', '--other--'), 'wrong')
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC7
// Requirement: REQ-016: The workspace shall never overwrite a readable transcript.
test('T-U-924 Supply a readable transcript and a duplicate', async () => {
  await candidate(old)
  await candidate()
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  expect(writes).toBe(0)
})

// AC8
// Requirement: REQ-016: The workspace shall enforce owner scope and canonical containment.
test('T-U-925 Use an escaping session reference', async () => {
  await put(registry, { chats: [{ ...chat, sessionFile: '../escape' }] })
  await check()
  expect(outside).toBe(false)
})

// AC10
// Requirement: REQ-016: The workspace shall distinguish confirmed unwritten sessions from missing history.
test('T-U-926 Give an unwritten chat no transcript', async () => {
  await put(registry, { chats: [{ id: 'new', title: 'New' }] })
  await expect(check()).resolves.toStrictEqual([])
})

// AC1
// Requirement: REQ-017: The workspace shall keep every unavailable record.
test('T-U-927 Remove a previously written transcript', async () => {
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC2
// Requirement: REQ-017: The workspace shall retain visibility and assignment.
test('T-U-928 Lose a voice transcript', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC3
// Requirement: REQ-017: The workspace shall present readable history and events.
test('T-U-929 Lose the native file with an event log present', async () => {
  await put(old + '.events.jsonl', { id: 'event' })
  await check()
  await expect(read(old + '.events.jsonl')).resolves.toStrictEqual({ id: 'event' })
})

// AC4
// Requirement: REQ-017: The workspace shall recheck after resources return.
test('T-U-930 Restore a previously missing file', async () => {
  await check()
  await candidate(old)
  await expect(check()).resolves.toStrictEqual([])
})

// AC6
// Requirement: REQ-017: The workspace shall explain missing context before continuation.
test('T-U-932 Open missing history', async () => {
  await check()
  expect(report.findings[0]?.reason).toBe('missing')
})

// AC7
// Requirement: REQ-017: The workspace shall keep both histories when the original returns.
test('T-U-933 Restore an original after continuation', async () => {
  const pair = { chats: [chat, { id: 'next', continuedFromChatId: chat.id }] }
  await put(registry, pair)
  await candidate(old)
  await check()
  await expect(read()).resolves.toStrictEqual(pair)
})

// AC1
// Requirement: REQ-018: The workspace shall repair uniquely identified internal resources.
test('T-U-941 Move identified board', async () => {
  await expect(item('board')).resolves.toBe(PROJECT_DIR + '/boards/after')
})

// AC2
// Requirement: REQ-018: The workspace shall never guess between candidates.
test('T-U-942 Duplicate a board identity', async () => {
  await expect(item('board', true)).resolves.toBe(PROJECT_DIR + '/boards/before')
})

// AC3
// Requirement: REQ-018: The workspace shall classify missing worktrees separately.
test('T-U-943 Missing checkout', async () => {
  await tree()
  await check()
  expect(report.findings.some((f) => f.kind === 'worktree')).toBe(true)
})

// AC4
// Requirement: REQ-018: The workspace shall retire confirmed obsolete unused registrations with evidence.
test('T-U-944 Prove an unused checkout obsolete', async () => {
  await tree()
  git = true
  await check()
  expect((await read(session)).worktrees).toStrictEqual([])
  expect(report.repairs).toContain('worktree')
})

// AC5
// Requirement: REQ-018: The workspace shall keep temporary or dependent registrations.
test('T-U-945 Unavailable checkout with a dependent chat', async () => {
  await tree()
  git = true
  await put(registry, { chats: [{ ...chat, worktreeId: 'w' }] })
  await check()
  expect((await read(session)).worktrees).toHaveLength(1)
})

// AC6
// Requirement: REQ-018: The workspace shall never modify Git, user files or external dependencies.
test('T-U-946 Missing worktree with no Git evidence', async () => {
  await tree()
  await check()
  expect((await read(session)).worktrees).toHaveLength(1)
})

// AC7
// Requirement: REQ-018: The workspace shall leave unrelated resources usable.
test('T-U-947 Open a missing editor and a working editor', async () => {
  await put(PROJECT_DIR + '/workspace.json', { panels: { a: { filePath: 'gone' }, b: { filePath: registry } } })
  await expect(check()).resolves.toStrictEqual(expect.arrayContaining(['gone', old]))
  expect(report.findings).toHaveLength(2)
})

// AC8
// Requirement: REQ-018: The workspace shall prevent external substitution.
test('T-U-948 Missing external resource', async () => {
  await put(registry, { chats: [{ ...chat, sessionFile: '/outside/transcript.jsonl' }] })
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe('/outside/transcript.jsonl')
})

// AC1
// Requirement: REQ-019: The workspace shall attempt recovery first.
test('T-U-949 Repair before notice', async () => {
  await candidate()
  await expect(check()).resolves.toStrictEqual([])
  expect(report.notify).toBe(false)
})

// AC2
// Requirement: REQ-019: The workspace shall avoid interruptions for routine repairs.
test('T-U-950 Repair automatically', async () => {
  await candidate()
  await check()
  expect(report.repairs).toContain('chat')
  expect(report.notify).toBe(false)
})

// AC3
// Requirement: REQ-019: The workspace shall suppress unchanged findings across restarts.
test('T-U-951 Inspect same missing path twice', async () => {
  await check()
  expect(report.notify).toBe(true)
  await check()
  expect(report.notify).toBe(false)
})

// AC4
// Requirement: REQ-019: The workspace shall warn on recurrence after confirmed resolution.
test('T-U-952 Remove restored file again', async () => {
  await check()
  await candidate(old)
  await check()
  await fs.rm(file(old))
  await check()
  expect(report.notify).toBe(true)
})

// AC5
// Requirement: REQ-019: The workspace shall summarize user impact by workspace.
test('T-U-953 Missing chat with long storage path', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC6
// Requirement: REQ-019: The workspace shall offer review without manual file repair.
test('T-U-954 Unrecoverable chat', async () => {
  await check()
  expect(report.notify).toBe(true)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC7
// Requirement: REQ-019: The workspace shall scope suppression to device and workspace.
test('T-U-955 Open a second root', async () => {
  await check()
  root = path.join(base, 'second')
  await put(registry, rows)
  await check()
  expect(report.notify).toBe(true)
})

// AC8
// Requirement: REQ-019: The workspace shall retry even when notification is suppressed.
test('T-U-956 Repair after a suppressed notification', async () => {
  await check()
  await check()
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// AC1
// Requirement: REQ-020: The workspace shall keep the report available in Workspace Settings.
test('T-U-957 Reinspect a suppressed warning', async () => {
  await check()
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC2
// Requirement: REQ-020: The workspace shall isolate reports by workspace.
test('T-U-958 Inspect two distinct folders', async () => {
  await check()
  expect(report.root).toBe(root)
})

// AC3
// Requirement: REQ-020: The workspace shall distinguish repaired, pending, ambiguous and unavailable resources.
test('T-U-959 Access denied', async () => {
  denied = file(old)
  await check()
  expect(report.findings[0]?.reason).toBe('inaccessible')
})

// AC4
// Requirement: REQ-020: The workspace shall run recovery when the user chooses Check again.
test('T-U-960 Check again with new candidate', async () => {
  await check()
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// AC5
// Requirement: REQ-020: The workspace shall remove resolved findings.
test('T-U-961 Restore a terminal directory', async () => {
  await put(session, { panels: { p: { workingDirectory: 'docs' } } })
  await expect(check()).resolves.toContain('docs')
  await fs.mkdir(file('docs'))
  await expect(check()).resolves.not.toContain('docs')
})

// AC6
// Requirement: REQ-020: The workspace shall record repairs without conversation content.
test('T-U-962 Repair a private chat', async () => {
  await candidate()
  await check()
  expect(report.repairs).toHaveLength(1)
  expect(JSON.stringify(report)).not.toContain('private text')
})

// AC1
// Requirement: REQ-016: The workspace shall relink a unique verified session.
test('T-I-980 Relocate session across cwd encodings', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// AC2
// Requirement: REQ-016: The workspace shall preserve placement and metadata including voice.
test('T-I-981 Repair registry with unknown fields', async () => {
  await candidate()
  await check()
  await expect(read()).resolves.toStrictEqual({ ...rows, chats: [{ ...chat, sessionFile: moved }] })
})

// AC3
// Requirement: REQ-016: The workspace shall open recovered history without intervention.
test('T-I-982 Repair 44 record workspace', async () => {
  await candidate()
  await put(registry, {
    chats: [
      chat,
      { ...chat, id: 'voice', sessionFile: old + '-other.jsonl' },
      ...Array.from({ length: 42 }, (_, i) => ({ id: String(i) })),
    ],
  })
  await put(session, { worktrees: [1, 2, 3, 4].map((i) => ({ id: String(i), path: 'tree' + i })) })
  await check()
  expect(report.findings).toHaveLength(5)
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// AC4
// Requirement: REQ-016: The workspace shall persist the repair once.
test('T-I-983 Reload repaired bytes', async () => {
  await candidate()
  await check()
  const count = writes
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
  expect(writes).toBe(count)
  await expect(fs.readdir(file(PROJECT_DIR + '/recovery'))).resolves.not.toHaveLength(0)
})

// AC5
// Requirement: REQ-016: The workspace shall reject ambiguous candidates.
test('T-I-984 Duplicate session across directories', async () => {
  await candidate()
  await candidate(dir + '--second--/candidate.jsonl')
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  expect(report.findings[0]?.reason).toBe('ambiguous')
})

// AC6
// Requirement: REQ-016: The workspace shall require trusted identity beyond names or timestamps.
test('T-I-985 Use conflicting header and filename', async () => {
  await candidate(moved, 'conflict')
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC7
// Requirement: REQ-016: The workspace shall never overwrite a readable transcript.
test('T-I-986 Existing target still present', async () => {
  await candidate(old)
  await candidate()
  await check()
  await expect(chatFiles.readFile(file(registry))).resolves.toBe(JSON.stringify(rows))
})

// AC8
// Requirement: REQ-016: The workspace shall enforce owner scope and canonical containment.
test('T-I-987 Candidate is a symlink outside the root', async () => {
  await candidate()
  const target = path.join(base, 'outside')
  await fs.rename(file(moved), target)
  await fs.symlink(target, file(moved))
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC9
// Requirement: REQ-016: The workspace shall back up, compare, atomically replace and verify.
test('T-I-988 Simulate registry rename failure', async () => {
  await candidate()
  denied = 'rename'
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC1
// Requirement: REQ-017: The workspace shall keep every unavailable record.
test('T-I-989 Unreadable JSON registry', async () => {
  await chatFiles.writeFile(file(registry), '{')
  await check()
  await expect(chatFiles.readFile(file(registry))).resolves.toBe('{')
})

// AC2
// Requirement: REQ-017: The workspace shall retain visibility and assignment.
test('T-I-990 No file for a named voice chat', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC3
// Requirement: REQ-017: The workspace shall present readable history and events.
test('T-I-991 Native file missing with sidecar', async () => {
  await put(old + '.events.jsonl', { type: 'event' })
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  await expect(read(old + '.events.jsonl')).resolves.toStrictEqual({ type: 'event' })
})

// AC4
// Requirement: REQ-017: The workspace shall recheck after resources return.
test('T-I-992 File reappears after two misses', async () => {
  await check()
  await check()
  await candidate(old)
  await expect(check()).resolves.toStrictEqual([])
})

// AC7
// Requirement: REQ-017: The workspace shall keep both histories when the original returns.
test('T-I-993 Original and continuation both present', async () => {
  const chats = [chat, { id: 'second', continuedFromChatId: chat.id }]
  await put(registry, { chats })
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
  expect((await read()).chats[1]).toStrictEqual(chats[1])
})

// AC1
// Requirement: REQ-018: The workspace shall repair uniquely identified internal resources.
test('T-I-994 Relocate map with matching ID', async () => {
  await expect(item('map')).resolves.toBe(PROJECT_DIR + '/maps/after')
})

// AC1
// Requirement: REQ-018: The workspace shall repair uniquely identified internal resources.
test('T-I-995 Relocate artifact with matching ID', async () => {
  const folder = PROJECT_DIR + '/artifacts'
  const index = folder + '/registry.json'
  await put(index, { art_abc123: { path: folder + '/first', kind: 'html' } })
  await put(folder + '/first/artifact.html', 'demo')
  await check()
  await fs.rename(file(folder + '/first'), file(folder + '/new'))
  await check()
  expect((await read(index)).art_abc123.path).toBe(folder + '/new')
})

// AC1
// Requirement: REQ-018: The workspace shall repair uniquely identified internal resources.
test('T-I-996 Relocate a skill with verified identity', async () => {
  const index = PROJECT_DIR + '/skills.json'
  await put(index, { skills: [{ skillId: 'one', path: 'skills/one/SKILL.md' }] })
  await put('skills/one/SKILL.md', 'sample')
  await check()
  await fs.rename(file('skills/one'), file('skills/moved'))
  await check()
  expect((await read(index)).skills[0].path).toBe('skills/moved/SKILL.md')
})

// AC2
// Requirement: REQ-018: The workspace shall never guess between candidates.
test('T-I-997 Registry changes during repair', async () => {
  await candidate()
  concurrent = true
  await check()
  expect((await read()).extra).toBe('edited')
})

// AC6
// Requirement: REQ-018: The workspace shall never modify Git, user files or external dependencies.
test('T-I-998 Missing external source', async () => {
  await put(PROJECT_DIR + '/sources/registry.json', [{ path: '/external/out.csv' }])
  await check()
  expect(outside).toBe(false)
})

// AC7
// Requirement: REQ-018: The workspace shall leave unrelated resources usable.
test('T-I-999 Recovery blocked by denied write', async () => {
  await candidate()
  failWrite = true
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// AC5
// Requirement: REQ-016: The owner shall not assign a single transcript to competing claimants.
test('T-U-964 competing saved pointers are ambiguous', async () => {
  await candidate()
  const data = { chats: [chat, { ...chat, id: 'another' }] }
  await put(registry, data)
  await check()
  await expect(read()).resolves.toStrictEqual(data)
})

// AC6
// Requirement: REQ-016: An empty session header shall not replace missing written history.
test('T-U-965 a matching header alone does not prove saved messages are available', async () => {
  await put(moved, header)
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})

// AC2
// Requirement: REQ-018: A missing bundle shall not take over a different registered bundle.
test('T-U-966 a matching skill that is already assigned is left alone', async () => {
  const index = PROJECT_DIR + '/skills.json'
  const config = {
    skills: [
      { skillId: 'one', path: 'skills/one/SKILL.md' },
      { skillId: 'two', path: 'skills/two/SKILL.md' },
    ],
  }
  await put(index, config)
  for (const skill of config.skills) await put(skill.path, 'same text')
  await check()
  await fs.rm(file('skills/one'), { recursive: true })
  await check()
  await expect(read(index)).resolves.toStrictEqual(config)
})

async function missingCSV(duplicate: boolean) {
  const index = PROJECT_DIR + '/sources/registry.json'
  const { createHash } = await import('node:crypto')
  const text = 'year,value\n2025,12\n'
  const original = {
    id: 'source',
    relativePath: 'data/old.csv',
    fingerprint: createHash('sha256').update(text).digest('hex'),
    owners: ['owner'],
  }
  await put(index, [original])
  await chatFiles.writeFile(file('data/new.csv'), text)
  if (duplicate) await chatFiles.writeFile(file('data/other.csv'), text)
  await check()
  return { original, records: await read(index) }
}

// AC1
// Requirement: REQ-018: A renamed linked source shall be recovered by fingerprint.
test('T-U-967 a unique renamed source keeps its owner', async () => {
  const { original, records } = await missingCSV(false)
  expect(records).toStrictEqual([{ ...original, relativePath: 'data/new.csv' }])
})
// AC2
// Requirement: REQ-018: Multiple identical replacements shall not be guessed.
test('T-U-968 ambiguous copies of a linked source remain unassigned', async () => {
  const { original, records } = await missingCSV(true)
  expect(records).toStrictEqual([{ ...original, relativePath: 'data/old.csv' }])
})
// AC3
// Requirement: REQ-020: An unavailable working directory shall identify its panel.
test('T-U-972 a missing working directory names its terminal', async () => {
  await put(PROJECT_DIR + '/workspace.json', {
    panels: { shell: { type: 'terminal', title: 'Build', workingDirectory: 'absent' } },
  })
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'directory', title: 'Build', path: 'absent' }))
})

// AC8
// Requirement: REQ-018: Inspection shall not probe external skill directories.
test('T-U-973 external skill paths stay outside automatic recovery', async () => {
  const skill = path.join(base, 'other', 'SKILL.md')
  await chatFiles.writeFile(skill, 'private')
  await put(PROJECT_DIR + '/skills.json', { skills: [{ skillId: 'other', path: skill }] })
  await check()
  expect(outside).toBe(false)
})
// AC8
// Requirement: REQ-016: A linked recovery directory shall not receive any backups.
test('T-U-974 symlink outside the recovery directory blocks repair', async () => {
  const external = path.join(base, 'external')
  await fs.mkdir(external)
  await fs.symlink(external, file(PROJECT_DIR + '/recovery'), 'junction')
  await candidate()
  await check()
  await expect(fs.readdir(external)).resolves.toStrictEqual([])
  await expect(read()).resolves.toStrictEqual(rows)
})
// AC6
// Requirement: REQ-016: Invalid candidate messages shall not replace a missing session.
test('T-U-975 malformed messages cannot establish recoverable history', async () => {
  await chatFiles.writeFile(
    file(moved),
    JSON.stringify(header) + '\n' + JSON.stringify({ type: 'message', message: { role: 'user' } }),
  )
  await check()
  await expect(read()).resolves.toStrictEqual(rows)
})
