// Workspace recovery — inspect the owning runtime and persisted files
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
let seen: string[] = []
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
  expect((await read(reg))[id].path).toBe(name + (duplicate ? '/before' : '/after'))
}

// Requirement: REQ-016 AC1: The workspace shall meet this outcome when tested — Resolve the same ID.
test('T-U-918 Move transcript to another historical directory', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// Requirement: REQ-016 AC2: The workspace shall meet this outcome when tested — Preserve outcome and placement.
test('T-U-919 Move a voice transcript', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0]).toEqual({ ...chat, sessionFile: moved })
})

// Requirement: REQ-016 AC3: The workspace shall meet this outcome when tested — No outstanding reference.
test('T-U-920 Rescan a repaired chat', async () => {
  await candidate()
  await check()
  expect(await check()).toEqual([])
})

// Requirement: REQ-016 AC4: The workspace shall meet this outcome when tested — Second pass performs no write.
test('T-U-921 Inspect a repair twice', async () => {
  await candidate()
  await check()
  const count = writes
  await check()
  expect(count).toBeGreaterThan(0)
  expect(writes).toBe(count)
})

// Requirement: REQ-016 AC5: The workspace shall meet this outcome when tested — Report ambiguity.
test('T-U-922 Supply duplicate matching headers', async () => {
  await candidate()
  await candidate(dir + '--other--/copy.jsonl')
  await check()
  expect(await read()).toEqual(rows)
  expect(report.findings[0]?.reason).toBe('ambiguous')
})

// Requirement: REQ-016 AC6: The workspace shall meet this outcome when tested — Keep the original pointer.
test('T-U-923 Supply equal filename with wrong header', async () => {
  await candidate(old.replace('--old--', '--other--'), 'wrong')
  await check()
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-016 AC7: The workspace shall meet this outcome when tested — Keep the readable file.
test('T-U-924 Supply a readable transcript and a duplicate', async () => {
  await candidate(old)
  await candidate()
  await check()
  expect(await read()).toEqual(rows)
  expect(writes).toBe(0)
})

// Requirement: REQ-016 AC8: The workspace shall meet this outcome when tested — Do not probe outside.
test('T-U-925 Use an escaping session reference', async () => {
  await put(registry, { chats: [{ ...chat, sessionFile: '../escape' }] })
  await check()
  expect(outside).toBe(false)
})

// Requirement: REQ-016 AC10: The workspace shall meet this outcome when tested — No missing issue.
test('T-U-926 Give an unwritten chat no transcript', async () => {
  await put(registry, { chats: [{ id: 'new', title: 'New' }] })
  expect(await check()).toEqual([])
})

// Requirement: REQ-017 AC1: The workspace shall meet this outcome when tested — Keep chat record.
test('T-U-927 Remove a previously written transcript', async () => {
  await check()
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-017 AC2: The workspace shall meet this outcome when tested — Name the conversation.
test('T-U-928 Lose a voice transcript', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-017 AC3: The workspace shall meet this outcome when tested — Preserve events.
test('T-U-929 Lose the native file with an event log present', async () => {
  await put(old + '.events.jsonl', { id: 'event' })
  await check()
  expect(await read(old + '.events.jsonl')).toEqual({ id: 'event' })
})

// Requirement: REQ-017 AC4: The workspace shall meet this outcome when tested — Clear outstanding loss.
test('T-U-930 Restore a previously missing file', async () => {
  await check()
  await candidate(old)
  expect(await check()).toEqual([])
})

// Requirement: REQ-017 AC6: The workspace shall meet this outcome when tested — Communicate context loss.
test('T-U-932 Open missing history', async () => {
  await check()
  expect(report.findings[0]?.reason).toBe('missing')
})

// Requirement: REQ-017 AC7: The workspace shall meet this outcome when tested — Preserve both records.
test('T-U-933 Restore an original after continuation', async () => {
  const pair = { chats: [chat, { id: 'next', continuedFromChatId: chat.id }] }
  await put(registry, pair)
  await candidate(old)
  await check()
  expect(await read()).toEqual(pair)
})

// Requirement: REQ-018 AC1: The workspace shall meet this outcome when tested — Repair the board path.
test('T-U-941 Move identified board', async () => {
  await item('board')
})

// Requirement: REQ-018 AC2: The workspace shall meet this outcome when tested — Keep ambiguous reference.
test('T-U-942 Duplicate a board identity', async () => {
  await item('board', true)
})

// Requirement: REQ-018 AC3: The workspace shall meet this outcome when tested — Classify worktree.
test('T-U-943 Missing checkout', async () => {
  await tree()
  await check()
  expect(report.findings.some((f) => f.kind === 'worktree')).toBe(true)
})

// Requirement: REQ-018 AC4: The workspace shall meet this outcome when tested — Retire with backup.
test('T-U-944 Prove an unused checkout obsolete', async () => {
  await tree()
  git = true
  await check()
  expect((await read(session)).worktrees).toEqual([])
  expect(report.repairs).toContain('worktree')
})

// Requirement: REQ-018 AC5: The workspace shall meet this outcome when tested — Keep registration.
test('T-U-945 Unavailable checkout with a dependent chat', async () => {
  await tree()
  git = true
  await put(registry, { chats: [{ ...chat, worktreeId: 'w' }] })
  await check()
  expect((await read(session)).worktrees).toHaveLength(1)
})

// Requirement: REQ-018 AC6: The workspace shall meet this outcome when tested — Do not remove it.
test('T-U-946 Missing worktree with no Git evidence', async () => {
  await tree()
  await check()
  expect((await read(session)).worktrees).toHaveLength(1)
})

// Requirement: REQ-018 AC7: The workspace shall meet this outcome when tested — Report only the missing editor.
test('T-U-947 Open a missing editor and a working editor', async () => {
  await put(PROJECT_DIR + '/workspace.json', { panels: { a: { filePath: 'gone' }, b: { filePath: registry } } })
  expect(await check()).toEqual(expect.arrayContaining(['gone', old]))
  expect(report.findings).toHaveLength(2)
})

// Requirement: REQ-018 AC8: The workspace shall meet this outcome when tested — Do not rebind.
test('T-U-948 Missing external resource', async () => {
  await put(registry, { chats: [{ ...chat, sessionFile: '/outside/transcript.jsonl' }] })
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe('/outside/transcript.jsonl')
})

// Requirement: REQ-019 AC1: The workspace shall meet this outcome when tested — No unresolved warning.
test('T-U-949 Repair before notice', async () => {
  await candidate()
  expect(await check()).toEqual([])
  expect(report.notify).toBe(false)
})

// Requirement: REQ-019 AC2: The workspace shall meet this outcome when tested — Record success silently.
test('T-U-950 Repair automatically', async () => {
  await candidate()
  await check()
  expect(report.repairs).toContain('chat')
  expect(report.notify).toBe(false)
})

// Requirement: REQ-019 AC3: The workspace shall meet this outcome when tested — No repeat warning.
test('T-U-951 Inspect same missing path twice', async () => {
  await check()
  expect(report.notify).toBe(true)
  await check()
  expect(report.notify).toBe(false)
})

// Requirement: REQ-019 AC4: The workspace shall meet this outcome when tested — Warn on recurrence.
test('T-U-952 Remove restored file again', async () => {
  await check()
  await candidate(old)
  await check()
  await fs.rm(file(old))
  await check()
  expect(report.notify).toBe(true)
})

// Requirement: REQ-019 AC5: The workspace shall meet this outcome when tested — Report human title.
test('T-U-953 Missing chat with long storage path', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-019 AC6: The workspace shall meet this outcome when tested — Offer review rather than file editing.
test('T-U-954 Unrecoverable chat', async () => {
  await check()
  expect(report.notify).toBe(true)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-019 AC7: The workspace shall meet this outcome when tested — Warn independently.
test('T-U-955 Open a second root', async () => {
  await check()
  root = path.join(base, 'second')
  await put(registry, rows)
  await check()
  expect(report.notify).toBe(true)
})

// Requirement: REQ-019 AC8: The workspace shall meet this outcome when tested — Retry successfully.
test('T-U-956 Repair after a suppressed notification', async () => {
  await check()
  await check()
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// Requirement: REQ-020 AC1: The workspace shall meet this outcome when tested — Report remains available.
test('T-U-957 Reinspect a suppressed warning', async () => {
  await check()
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-020 AC2: The workspace shall meet this outcome when tested — Identify report owner.
test('T-U-958 Inspect two distinct folders', async () => {
  await check()
  expect(report.root).toBe(root)
})

// Requirement: REQ-020 AC3: The workspace shall meet this outcome when tested — Classify inaccessible separately.
test('T-U-959 Access denied', async () => {
  denied = file(old)
  await check()
  expect(report.findings[0]?.reason).toBe('inaccessible')
})

// Requirement: REQ-020 AC4: The workspace shall meet this outcome when tested — Repair pointer.
test('T-U-960 Check again with new candidate', async () => {
  await check()
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// Requirement: REQ-020 AC5: The workspace shall meet this outcome when tested — Clear finding.
test('T-U-961 Restore a terminal directory', async () => {
  await put(session, { panels: { p: { workingDirectory: 'docs' } } })
  expect(await check()).toContain('docs')
  await fs.mkdir(file('docs'))
  expect(await check()).not.toContain('docs')
})

// Requirement: REQ-020 AC6: The workspace shall meet this outcome when tested — Do not log transcript content.
test('T-U-962 Repair a private chat', async () => {
  await candidate()
  await check()
  expect(report.repairs).toHaveLength(1)
  expect(JSON.stringify(report)).not.toContain('private text')
})

// Requirement: REQ-016 AC1: The workspace shall meet this outcome when tested — Repair relative reference.
test('T-I-980 Relocate session across cwd encodings', async () => {
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
})

// Requirement: REQ-016 AC2: The workspace shall meet this outcome when tested — Preserve metadata.
test('T-I-981 Repair registry with unknown fields', async () => {
  await candidate()
  await check()
  expect(await read()).toEqual({ ...rows, chats: [{ ...chat, sessionFile: moved }] })
})

// Requirement: REQ-016 AC3: The workspace shall meet this outcome when tested — Only missing voice and checkout findings remain.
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

// Requirement: REQ-016 AC4: The workspace shall meet this outcome when tested — Validate backup and idempotence.
test('T-I-983 Reload repaired bytes', async () => {
  await candidate()
  await check()
  const count = writes
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
  expect(writes).toBe(count)
  expect(await fs.readdir(file(PROJECT_DIR + '/recovery'))).not.toHaveLength(0)
})

// Requirement: REQ-016 AC5: The workspace shall meet this outcome when tested — Reject ambiguity.
test('T-I-984 Duplicate session across directories', async () => {
  await candidate()
  await candidate(dir + '--second--/candidate.jsonl')
  await check()
  expect(await read()).toEqual(rows)
  expect(report.findings[0]?.reason).toBe('ambiguous')
})

// Requirement: REQ-016 AC6: The workspace shall meet this outcome when tested — No false match.
test('T-I-985 Use conflicting header and filename', async () => {
  await candidate(moved, 'conflict')
  await check()
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-016 AC7: The workspace shall meet this outcome when tested — Preserve original bytes.
test('T-I-986 Existing target still present', async () => {
  await candidate(old)
  await candidate()
  await check()
  expect(await chatFiles.readFile(file(registry))).toBe(JSON.stringify(rows))
})

// Requirement: REQ-016 AC8: The workspace shall meet this outcome when tested — Reject external content.
test('T-I-987 Candidate is a symlink outside the root', async () => {
  await candidate()
  const target = path.join(base, 'outside')
  await fs.rename(file(moved), target)
  await fs.symlink(target, file(moved))
  await check()
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-016 AC9: The workspace shall meet this outcome when tested — Retain original bytes.
test('T-I-988 Simulate registry rename failure', async () => {
  await candidate()
  denied = 'rename'
  await check()
  expect(await read()).toEqual(rows)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-017 AC1: The workspace shall meet this outcome when tested — Leave damaged bytes untouched.
test('T-I-989 Unreadable JSON registry', async () => {
  await chatFiles.writeFile(file(registry), '{')
  await check()
  expect(await chatFiles.readFile(file(registry))).toBe('{')
})

// Requirement: REQ-017 AC2: The workspace shall meet this outcome when tested — Report identifiable loss.
test('T-I-990 No file for a named voice chat', async () => {
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-017 AC3: The workspace shall meet this outcome when tested — Preserve available history.
test('T-I-991 Native file missing with sidecar', async () => {
  await put(old + '.events.jsonl', { type: 'event' })
  await check()
  expect(await read()).toEqual(rows)
  expect(await read(old + '.events.jsonl')).toEqual({ type: 'event' })
})

// Requirement: REQ-017 AC4: The workspace shall meet this outcome when tested — Clear warning.
test('T-I-992 File reappears after two misses', async () => {
  await check()
  await check()
  await candidate(old)
  expect(await check()).toEqual([])
})

// Requirement: REQ-017 AC7: The workspace shall meet this outcome when tested — Keep IDs and relationship.
test('T-I-993 Original and continuation both present', async () => {
  const chats = [chat, { id: 'second', continuedFromChatId: chat.id }]
  await put(registry, { chats })
  await candidate()
  await check()
  expect((await read()).chats[0].sessionFile).toBe(moved)
  expect((await read()).chats[1]).toEqual(chats[1])
})

// Requirement: REQ-018 AC1: The workspace shall meet this outcome when tested — Persist corrected map link.
test('T-I-994 Relocate map with matching ID', async () => {
  await item('map')
})

// Requirement: REQ-018 AC1: The workspace shall meet this outcome when tested — Persist corrected artifact link.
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

// Requirement: REQ-018 AC1: The workspace shall meet this outcome when tested — Persist correct bundle.
test('T-I-996 Relocate a skill with verified identity', async () => {
  const index = PROJECT_DIR + '/skills.json'
  await put(index, { skills: [{ skillId: 'one', path: 'skills/one/SKILL.md' }] })
  await put('skills/one/SKILL.md', 'sample')
  await check()
  await fs.rename(file('skills/one'), file('skills/moved'))
  await check()
  expect((await read(index)).skills[0].path).toBe('skills/moved/SKILL.md')
})

// Requirement: REQ-018 AC2: The workspace shall meet this outcome when tested — Never overwrite the new edit.
test('T-I-997 Registry changes during repair', async () => {
  await candidate()
  concurrent = true
  await check()
  expect((await read()).extra).toBe('edited')
})

// Requirement: REQ-018 AC6: The workspace shall meet this outcome when tested — No external read or substitution.
test('T-I-998 Missing external source', async () => {
  await put(PROJECT_DIR + '/sources/registry.json', [{ path: '/external/out.csv' }])
  await check()
  expect(outside).toBe(false)
})

// Requirement: REQ-018 AC7: The workspace shall meet this outcome when tested — Workspace still opens with findings.
test('T-I-999 Recovery blocked by denied write', async () => {
  await candidate()
  failWrite = true
  await check()
  expect(await read()).toEqual(rows)
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'chat', title: 'Travel' }))
})

// Requirement: REQ-016 AC5: The owner shall not assign a single transcript to competing claimants.
test('T-U-964 competing saved pointers are ambiguous', async () => {
  await candidate()
  const data = { chats: [chat, { ...chat, id: 'another' }] }
  await put(registry, data)
  await check()
  expect(await read()).toEqual(data)
})

// Requirement: REQ-016 AC6: An empty session header shall not replace missing written history.
test('T-U-965 a matching header alone does not prove saved messages are available', async () => {
  await put(moved, header)
  await check()
  expect(await read()).toEqual(rows)
})

// Requirement: REQ-018 AC2: A missing bundle shall not take over a different registered bundle.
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
  expect(await read(index)).toEqual(config)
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
  expect(await read(index)).toEqual([{ ...original, relativePath: duplicate ? 'data/old.csv' : 'data/new.csv' }])
}

// Requirement: REQ-018 AC1: A renamed linked source shall be recovered by fingerprint.
test('T-U-967 a unique renamed source keeps its owner', async () => {
  await missingCSV(false)
})
// Requirement: REQ-018 AC2: Multiple identical replacements shall not be guessed.
test('T-U-968 ambiguous copies of a linked source remain unassigned', async () => {
  await missingCSV(true)
})
// Requirement: REQ-020 AC3: An unavailable working directory shall identify its panel.
test('T-U-972 a missing working directory names its terminal', async () => {
  await put(PROJECT_DIR + '/workspace.json', {
    panels: { shell: { type: 'terminal', title: 'Build', workingDirectory: 'absent' } },
  })
  await check()
  expect(report.findings).toContainEqual(expect.objectContaining({ kind: 'directory', title: 'Build', path: 'absent' }))
})

// Requirement: REQ-018 AC8: Inspection shall not probe external skill directories.
test('T-U-973 external skill paths stay outside automatic recovery', async () => {
  const skill = path.join(base, 'other', 'SKILL.md')
  await chatFiles.writeFile(skill, 'private')
  await put(PROJECT_DIR + '/skills.json', { skills: [{ skillId: 'other', path: skill }] })
  await check()
  expect(outside).toBe(false)
})
// Requirement: REQ-016 AC8: A linked recovery directory shall not receive any backups.
test('T-U-974 symlink outside the recovery directory blocks repair', async () => {
  const external = path.join(base, 'external')
  await fs.mkdir(external)
  await fs.symlink(external, file(PROJECT_DIR + '/recovery'), 'junction')
  await candidate()
  await check()
  expect(await fs.readdir(external)).toEqual([])
  expect(await read()).toEqual(rows)
})
// Requirement: REQ-016 AC6: Invalid candidate messages shall not replace a missing session.
test('T-U-975 malformed messages cannot establish recoverable history', async () => {
  await chatFiles.writeFile(
    file(moved),
    JSON.stringify(header) + '\n' + JSON.stringify({ type: 'message', message: { role: 'user' } }),
  )
  await check()
  expect(await read()).toEqual(rows)
})
